// Only the Studio's own vercel.app hosts (behind Vercel sign-in) may use this route.
function studioHostOnly(req) {
  const host = req.headers.host || '';
  return host === 'revelere-studio.vercel.app'
    || /^revelere-studio-[a-z0-9-]+-revelere\.vercel\.app$/.test(host)
    || host === 'revelere-studio-revelere.vercel.app';
}

export default async function handler(req, res) {
  if (!studioHostOnly(req)) return res.status(404).end();
  if (req.method !== 'POST') return res.status(405).end();

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': process.env.Anthropic,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify(req.body),
  });

  const data = await response.json();
  res.status(response.status).json(data);
}
