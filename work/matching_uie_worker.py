"""Local, extractive UIE. Reads JSON documents and streams exact source spans."""
import argparse
import json
import os
import sys
from pathlib import Path

os.environ.setdefault('HF_HUB_OFFLINE', '1')
os.environ.setdefault('TOKENIZERS_PARALLELISM', 'false')
import torch
from safetensors.torch import load_file
from transformers import BertTokenizerFast, ErnieConfig, ErnieModel
from uie_domain_data import domain_windows


class UIE(torch.nn.Module):
    def __init__(self, config):
        super().__init__()
        self.encoder = ErnieModel(config)
        self.linear_start = torch.nn.Linear(config.hidden_size, 1)
        self.linear_end = torch.nn.Linear(config.hidden_size, 1)

    def forward(self, **inputs):
        seq = self.encoder(**inputs).last_hidden_state
        return self.linear_start(seq).squeeze(-1).sigmoid(), self.linear_end(seq).squeeze(-1).sigmoid()


def decode(starts, ends, offsets, ids, source, bias, threshold):
    starts_at = [i for i, p in enumerate(starts) if p > threshold and ids[i] == 1 and offsets[i][1] > offsets[i][0]]
    ends_at = [i for i, p in enumerate(ends) if p > threshold and ids[i] == 1 and offsets[i][1] > offsets[i][0]]
    pointer, pairs = 0, []
    for end in ends_at:
        start = None
        while pointer < len(starts_at) and starts_at[pointer] <= end:
            start = starts_at[pointer]
            pointer += 1
        if start is not None:
            lo, hi = offsets[start][0] + bias, offsets[end][1] + bias
            if 0 <= lo < hi <= len(source):
                pairs.append({'text': source[lo:hi], 'start': lo, 'end': hi, 'score': round(float(starts[start] * ends[end]), 6)})
    return pairs


def extract(model, tokenizer, source, kind, domain=None):
    if domain and kind not in domain.get('kinds',[domain.get('kind')]):raise ValueError('Domain UIE does not support this document kind')
    if domain and (domain.get('version') not in ['uie-jd-domain-v1','uie-typed-domain-v1'] or domain.get('window')!='statements-340' or not 0<domain.get('threshold',0)<1):raise ValueError('Invalid UIE domain metadata')
    prompts = {f:[label] for f,label in domain['prompts'].items()} if domain else {'skills': ['专业技能'], 'tasks': ['工作职责' if kind == 'jd' else '项目职责']}
    result = {}
    for field, labels in prompts.items():
        found = {}
        for label in labels:
            bounds=domain_windows(source) if domain else [(bias,min(len(source),bias+320)) for bias in range(0,len(source),272)]
            for bias,hi in bounds:
                chunk = source[bias:hi]
                encoded = tokenizer(label, chunk, return_offsets_mapping=True, return_tensors='pt', truncation=False)
                offsets, ids = encoded.pop('offset_mapping')[0].tolist(), encoded.sequence_ids(0)
                # Tokenizers can omit U+FFFD/control characters at the end of a
                # source. Offset coverage alone is not evidence of truncation.
                # Disable truncation and enforce the actual token limit instead.
                if encoded['input_ids'].shape[1] > 384:
                    raise ValueError('UIE source window exceeds token limit')
                with torch.inference_mode():
                    starts, ends = model(**encoded)
                for item in decode(starts[0].tolist(), ends[0].tolist(), offsets, ids, source, bias, domain['threshold'] if domain else .5):
                    # JSON offsets are UTF-16, matching the JavaScript consumer.
                    lo, hi = item['start'], item['end']
                    item['start'] = len(source[:lo].encode('utf-16-le')) // 2
                    item['end'] = len(source[:hi].encode('utf-16-le')) // 2
                    found[(item['start'], item['end'])] = item
        result[field] = sorted(found.values(), key=lambda x: (x['start'], x['end']))
    return result


def extract_batched(model, tokenizer, source, kind, domain, fields, batch_size=16):
    if not domain or kind not in domain.get('kinds', [domain.get('kind')]):
        raise ValueError('Domain UIE does not support this document kind')
    if domain.get('window') != 'statements-340' or not 0 < domain.get('threshold', 0) < 1:
        raise ValueError('Invalid UIE domain metadata')
    prompts = domain['prompts']
    if any(f not in prompts for f in fields): raise ValueError('Unsupported extraction field')
    requests = [(f, prompts[f], lo, hi) for f in fields for lo, hi in domain_windows(source)]
    found = {f: {} for f in fields}
    for offset in range(0, len(requests), batch_size):
        batch = requests[offset:offset+batch_size]
        encoded = tokenizer([r[1] for r in batch], [source[r[2]:r[3]] for r in batch],
                            return_offsets_mapping=True, return_tensors='pt', padding=True,
                            truncation=False)
        offsets = encoded.pop('offset_mapping').tolist()
        seq_ids = [encoded.sequence_ids(i) for i in range(len(batch))]
        for i, (_, _, lo, hi) in enumerate(batch):
            if int(encoded['attention_mask'][i].sum()) > 384:
                raise ValueError('UIE source window exceeds token limit')
        with torch.inference_mode(): starts, ends = model(**encoded)
        for i, (field, _, lo, _) in enumerate(batch):
            for item in decode(starts[i].tolist(), ends[i].tolist(), offsets[i], seq_ids[i], source, lo, domain['threshold']):
                begin, end = item['start'], item['end']
                item['start'] = len(source[:begin].encode('utf-16-le')) // 2
                item['end'] = len(source[:end].encode('utf-16-le')) // 2
                found[field][(item['start'], item['end'])] = item
    return {field: sorted(rows.values(), key=lambda r: (r['start'], r['end'])) for field, rows in found.items()}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--model', required=True)
    parser.add_argument('--input')
    parser.add_argument('--stream', action='store_true')
    parser.add_argument('--threads', type=int, default=2)
    parser.add_argument('--fields', default='')
    parser.add_argument('--isolate-errors', action='store_true')
    args = parser.parse_args()
    if bool(args.input) == bool(args.stream): parser.error('Choose --input or --stream')
    if not 1 <= args.threads <= 8: parser.error('threads must be 1..8')
    torch.set_num_threads(args.threads)
    torch.set_num_interop_threads(1)
    folder = Path(args.model)
    model = UIE(ErnieConfig.from_dict(json.loads((folder / 'config.json').read_text(encoding='utf-8'))))
    weights = load_file(str(folder / 'model.safetensors'), device='cpu')
    weights = {k.replace('.LayerNorm.gamma', '.LayerNorm.weight').replace('.LayerNorm.beta', '.LayerNorm.bias'): v for k, v in weights.items()}
    model.load_state_dict(weights, strict=True)
    model.eval()
    tokenizer = BertTokenizerFast(vocab_file=str(folder / 'vocab.txt'), do_lower_case=True)
    domain_file=folder/'uie-domain.json'
    domain=json.loads(domain_file.read_text('utf-8')) if domain_file.exists() else None
    docs = (json.loads(line) for line in sys.stdin if line.strip()) if args.stream else json.loads(Path(args.input).read_text(encoding='utf-8'))
    for doc in docs:
        try:
            profile = extract_batched(model, tokenizer, doc['text'], doc['kind'], domain, args.fields.split(',')) if args.fields else extract(model, tokenizer, doc['text'], doc['kind'], domain)
            row = {'key': doc['key'], 'profile': profile}
        except Exception as error:
            if not args.isolate_errors: raise
            row = {'key': doc['key'], 'error': str(error)[:500]}
        print(json.dumps(row, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
