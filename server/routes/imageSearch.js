import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { requireAuth } from '../middleware/auth.js';
import { normalizeImageQuery, searchImages, fetchPickedImage } from '../imageSearch.js';

// 🔍 Bildersuche im Rezeptformular (server/imageSearch.js): search + download of the picked image.
// Nothing is stored here — the form uploads the image with the recipe (POST /api/meals/:id/photo).
const router = Router();
router.use(requireAuth);

const perUser = (max, error) => rateLimit({
  windowMs: 10 * 60 * 1000,
  max,
  keyGenerator: (req) => String(req.userId),
  message: { error },
});
const searchLimiter = perUser(40, 'Zu viele Bildersuchen. Bitte warte ein paar Minuten.');
const fetchLimiter = perUser(60, 'Zu viele Bilder geladen. Bitte warte ein paar Minuten.');

// GET /api/image-search?q=… → { query, results: [{ image, thumbnail, width, height, title, pageUrl, site }] }
router.get('/', searchLimiter, async (req, res) => {
  const query = normalizeImageQuery(req.query.q);
  if (query.length < 2) return res.status(400).json({ error: 'Bitte einen Suchbegriff eingeben' });
  try {
    const results = await searchImages(query);
    res.json({ query, results });
  } catch (err) {
    console.error('Image search failed:', err.message);
    res.status(502).json({ error: 'Die Bildersuche ist gerade nicht erreichbar. Bitte später nochmal versuchen.' });
  }
});

// POST /api/image-search/fetch { image, thumbnail, pageUrl } → the image as JPEG (≤ 1600 px).
// X-Image-Source: original | thumbnail (the original host refused, only the small preview came).
router.post('/fetch', fetchLimiter, async (req, res) => {
  const { image, thumbnail, pageUrl } = req.body || {};
  const tooLong = [image, thumbnail, pageUrl].some(v => v != null && (typeof v !== 'string' || v.length > 4000));
  if (tooLong || (!image && !thumbnail)) return res.status(400).json({ error: 'Ungültige Bildangabe' });
  try {
    const picked = await fetchPickedImage({ image, thumbnail, pageUrl });
    if (!picked) return res.status(422).json({ error: 'Dieses Bild lässt sich nicht laden. Bitte ein anderes wählen.' });
    res.set({
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'no-store',
      'X-Image-Source': picked.source,
    });
    res.send(picked.buffer);
  } catch (err) {
    console.error('Image fetch failed:', err.message);
    res.status(500).json({ error: 'Bild konnte nicht geladen werden' });
  }
});

export default router;
