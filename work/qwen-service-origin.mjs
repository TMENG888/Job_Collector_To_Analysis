const privateOrigin = 'https://llm-w9jb83fq7jia0ok4.cn-beijing.maas.aliyuncs.com';

// Both APIs use the same regional workspace and API key, with different paths.
export function resolveQwenOrigin(value) {
  if (!value?.trim()) return privateOrigin;
  const url = new URL(value.trim());
  const supported = /^(?:dashscope(?:-intl|-us)?\.aliyuncs\.com|[a-z0-9-]+\.[a-z0-9-]+\.maas\.aliyuncs\.com)$/.test(url.hostname);
  if (!supported || url.protocol !== 'https:' || url.port || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error('JOB_QWEN_SERVICE_ORIGIN 需要阿里云 DashScope 或 MaaS 的 HTTPS 服务域名');
  }
  return url.origin;
}

export const qwenServiceOrigin = resolveQwenOrigin(process.env.JOB_QWEN_SERVICE_ORIGIN);
