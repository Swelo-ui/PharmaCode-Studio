function extractDriveFileId(rawUrl) {
  const url = String(rawUrl || "").trim();
  const m1 = url.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (m1) return m1[1];
  const m2 = url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (m2 && url.includes("drive.google.com")) return m2[1];
  return null;
}

module.exports = async function handler(req, res) {
  const rawUrl = req.query?.url;
  if (!rawUrl || typeof rawUrl !== "string") {
    return res.status(400).json({ ok: false, error: "Missing url parameter" });
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return res.status(400).json({ ok: false, error: "Invalid URL" });
  }

  const allowedHosts = new Set(["drive.google.com", "docs.google.com", "drive.usercontent.google.com"]);
  if (parsed.protocol !== "https:" || !allowedHosts.has(parsed.hostname)) {
    return res.status(403).json({ ok: false, error: "Only Google Drive HTTPS links are allowed" });
  }

  const fileId = extractDriveFileId(rawUrl);
  const fetchUrl = fileId ? `https://drive.google.com/uc?export=download&id=${fileId}` : rawUrl;

  try {
    const upstream = await fetch(fetchUrl, {
      headers: { "User-Agent": "Mozilla/5.0" },
      redirect: "follow",
    });
    if (!upstream.ok) {
      return res.status(502).json({ ok: false, error: `Upstream HTTP ${upstream.status}` });
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.subarray(0, 4).toString("latin1") !== "%PDF") {
      return res.status(502).json({ ok: false, error: "Drive link is not a direct public PDF" });
    }
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Length", String(buf.length));
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "public, max-age=3600");
    return res.status(200).send(buf);
  } catch (err) {
    return res.status(502).json({ ok: false, error: `Could not fetch Drive PDF: ${err.message}` });
  }
};
