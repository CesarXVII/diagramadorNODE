const archiver = require('archiver');
const { generateFlutterProject } = require('../utils/generate.flutter');

async function generateFlutterZip(req, res) {
  try {
    const { model, appId = 'com.example.app', appName = 'flutter_app', baseUrl } = req.body || {};
    if (!model) return res.status(400).json({ error: 'Debe enviar "model" en el body' });

    const files = generateFlutterProject(model, { appId, appName, baseUrl });

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${appName}.zip"`);

    const zip = archiver('zip', { zlib: { level: 9 } });
    zip.on('error', (err) => {
      console.error('[generate-flutter] zip error:', err);
      if (!res.headersSent) res.status(500).end(String(err?.message || err));
    });
    zip.pipe(res);

    for (const [path, content] of Object.entries(files)) {
      zip.append(content, { name: path });
    }
    await zip.finalize();
  } catch (err) {
    console.error('[generate-flutter]', err);
    if (!res.headersSent) {
      res.status(500).json({ error: err?.message || String(err), stack: err?.stack });
    }
  }
}

module.exports = { generateFlutterZip };
