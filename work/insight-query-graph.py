"""LangGraph owns routing; existing Node services own queries and confirmations.

Only JSON-line RPC is accepted. No model code/SQL is evaluated here.
Conversation checkpoints are persisted by the encrypted session repository.
"""
import json
import sys
import re
from contextlib import nullcontext
from typing import TypedDict
from langgraph.graph import StateGraph, START, END
from langsmith import Client, tracing_context
from langchain_core.tracers.langchain import LangChainTracer, wait_for_all_tracers
from urllib3.util.retry import Retry


def scrub_trace(value, depth=0):
    if depth > 18:
        return '[depth limit]'
    if isinstance(value, str):
        value = re.sub(r'\b(?:lsv2_[\w-]+|sk-[\w-]+)\b', '[secret hidden]', value)
        value = re.sub(r'Bearer\s+[^\s"\']+', 'Bearer [hidden]', value, flags=re.I)
        value = re.sub(r'[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}', '[email hidden]', value, flags=re.I)
        value = re.sub(r'(?<!\d)1[3-9]\d{9}(?!\d)', '[phone hidden]', value)
        value = re.sub(r'(?<!\d)\d{17}[\dXx](?!\w)', '[ID hidden]', value)
        return value[:16000]
    if isinstance(value, list):
        return [scrub_trace(v, depth+1) for v in value[:100]]
    if isinstance(value, dict):
        return {k: scrub_trace(v, depth+1) for k, v in value.items() if not re.fullmatch(r'api_?key|encrypted_key|authorization|cookie|password|token|secret|env|headers|resume|pendingResume|attachments?|base64|file_content|raw_resume|reasoning_content', k, re.I)}
    return value


class QueryState(TypedDict, total=False):
    plan: dict
    readiness: dict
    related_statuses: dict
    evidence: list
    response: dict


def rpc(name, payload):
    print(json.dumps({"call": name, "payload": payload}, ensure_ascii=False), flush=True)
    reply = json.loads(sys.stdin.readline())
    if "error" in reply:
        raise RuntimeError(reply["error"])
    return reply["value"]


def build_graph():
    graph = StateGraph(QueryState)
    graph.add_node("validate_plan", lambda s: {"plan": rpc("validate_plan", s["plan"])})
    graph.add_node("select_roles", lambda s: {"plan": rpc("select_roles", s["plan"])})
    graph.add_node("check_readiness", lambda s: {"readiness": rpc("check_readiness", s["plan"])})
    graph.add_node("check_related_tasks", lambda s: {"related_statuses": rpc("check_related_tasks", s["plan"])})
    graph.add_node("query_metrics", lambda s: {"evidence": rpc("query_metrics", s["plan"])})
    graph.add_node("query_catalog", lambda s: {"evidence": rpc("query_catalog", s["plan"])})
    graph.add_node("prepare_gap", lambda s: {"response": rpc("prepare_gap", s)})
    graph.add_node("compose_answer", lambda s: {"response": rpc("compose_answer", s)})
    graph.add_node("validate_evidence", lambda s: {"response": rpc("validate_evidence", s["response"])})
    graph.add_edge(START, "validate_plan")
    graph.add_conditional_edges("validate_plan", lambda s: "query_catalog" if s["plan"].get("kind") == "catalog" else "select_roles")
    graph.add_edge("select_roles", "check_readiness")
    graph.add_conditional_edges("check_readiness", lambda s: "check_related_tasks" if s["readiness"].get("check_related") else "query_metrics" if s["readiness"]["status"] == "ready" else "prepare_gap")
    graph.add_conditional_edges("check_related_tasks", lambda s: "query_metrics" if s["readiness"]["status"] == "ready" else "prepare_gap")
    graph.add_edge("query_metrics", "compose_answer")
    graph.add_edge("query_catalog", "compose_answer")
    graph.add_edge("compose_answer", "validate_evidence")
    graph.add_edge("prepare_gap", "validate_evidence")
    graph.add_edge("validate_evidence", END)
    return graph.compile()


if __name__ == "__main__":
    client = None
    try:
        payload = json.loads(sys.stdin.readline())
        tracing = payload.pop('tracing', None)
        context = nullcontext()
        if tracing and tracing.get('enabled'):
            try:
                client = Client(api_url=tracing['endpoint'], api_key=tracing['apiKey'],
                                workspace_id=tracing.get('workspaceId') or None, timeout_ms=2000,
                                retry_config=Retry(total=0), anonymizer=scrub_trace, omit_traced_runtime_info=True)
                context = tracing_context(enabled=True, client=client, project_name=tracing['project'], parent=tracing.get('parent'))
            except Exception:
                print('[langsmith] tracing setup unavailable; continuing query', file=sys.stderr)
        callbacks = [LangChainTracer(client=client, project_name=tracing['project'])] if client else []
        with context:
            state = build_graph().invoke(payload, config={'run_name': 'job_insight_graph', 'callbacks': callbacks})
        print(json.dumps({"done": state["response"]}, ensure_ascii=False), flush=True)
    except Exception as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False), flush=True)
        sys.exit(1)
    finally:
        if client:
            try:
                wait_for_all_tracers()
                client.flush(timeout=3)
            except Exception:
                print('[langsmith] flush incomplete', file=sys.stderr)
