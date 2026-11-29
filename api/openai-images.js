export const config = { api: { bodyParser: false } };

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

  // Read raw multipart body and forward it unchanged to OpenAI
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);

  const response = await fetch('https://api.openai.com/v1/images/edits', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.OpenAi}`,
      'Content-Type': req.headers['content-type'],
    },
    body,
  });

  const data = await response.json();
  res.status(response.status).json(data);
}
