import { Router } from 'express';
import bcrypt from 'bcrypt';
import { rateLimit } from 'express-rate-limit';
import db from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { hasNapoAccess } from './napo.js';
import { hasMensaAccess } from './mensa.js';

const router = Router();

const BCRYPT_ROUNDS = 12;
// Compared against when the e-mail is unknown, so login takes the same time either way.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('essensplaner-timing-dummy', BCRYPT_ROUNDS);
const REGISTER_ACCEPTED_MESSAGE = 'Registrierung erfolgreich! Dein Konto muss zuerst von einem Administrator freigeschaltet werden. Bitte kontaktiere den Admin.';
// Meal ids from the localStorage migration become file names (photos) and URL parts.
const SAFE_MEAL_ID = /^[A-Za-z0-9_-]{1,100}$/;

const authLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  message: { error: 'Zu viele Anfragen. Bitte versuche es später erneut.' }
});

router.post('/register', authLimiter, async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ error: 'E-Mail und Passwort sind erforderlich' });
    }

    if (typeof email !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ error: 'E-Mail und Passwort sind erforderlich' });
    }

    if (password.length < 8) {
      return res.status(400).json({ error: 'Passwort muss mindestens 8 Zeichen lang sein' });
    }
    if (password.length > 200) {
      return res.status(400).json({ error: 'Passwort ist zu lang (max. 200 Zeichen)' });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (email.length > 254 || !emailRegex.test(email)) {
      return res.status(400).json({ error: 'Ungültige E-Mail-Adresse' });
    }

    // Same answer (and same bcrypt work) whether or not the address already has an account,
    // so registration cannot be used to find out who uses the app.
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email.toLowerCase());
    if (!existing) {
      db.prepare(
        'INSERT INTO users (email, password_hash) VALUES (?, ?)'
      ).run(email.toLowerCase(), passwordHash);
    }

    res.status(202).json({ message: REGISTER_ACCEPTED_MESSAGE });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Registrierung fehlgeschlagen' });
  }
});

router.post('/login', authLimiter, async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ error: 'E-Mail und Passwort sind erforderlich' });
    }

    if (typeof email !== 'string' || typeof password !== 'string') {
      return res.status(401).json({ error: 'Ungültige E-Mail oder Passwort' });
    }

    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email.toLowerCase());
    const valid = await bcrypt.compare(password, user ? user.password_hash : DUMMY_PASSWORD_HASH);
    if (!user || !valid) {
      return res.status(401).json({ error: 'Ungültige E-Mail oder Passwort' });
    }

    if (!user.is_approved) {
      return res.status(403).json({ error: 'Dein Konto wurde noch nicht freigeschaltet. Bitte kontaktiere den Administrator.' });
    }

    // Fresh session id on login (no session fixation through a pre-set cookie).
    await new Promise((resolve, reject) => req.session.regenerate(err => (err ? reject(err) : resolve())));
    req.session.userId = user.id;
    await new Promise((resolve, reject) => req.session.save(err => (err ? reject(err) : resolve())));

    res.json({
      id: user.id,
      email: user.email,
      defaultServings: user.default_servings,
      isAdmin: !!user.is_admin,
      napoMenu: hasNapoAccess(user.email),
      mensaMenu: hasMensaAccess(user.email),
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Anmeldung fehlgeschlagen' });
  }
});

router.post('/logout', (req, res) => {
  req.session.destroy((err) => {
    if (err) {
      return res.status(500).json({ error: 'Abmeldung fehlgeschlagen' });
    }
    res.clearCookie('connect.sid');
    res.json({ ok: true });
  });
});

router.get('/me', requireAuth, (req, res) => {
  const user = db.prepare('SELECT id, email, default_servings, is_admin, is_approved FROM users WHERE id = ?').get(req.userId);
  if (!user) {
    return res.status(404).json({ error: 'Benutzer nicht gefunden' });
  }
  if (!user.is_approved) {
    req.session.destroy(() => {});
    return res.status(403).json({ error: 'Dein Konto wurde noch nicht freigeschaltet.' });
  }
  res.json({
    id: user.id,
    email: user.email,
    defaultServings: user.default_servings,
    isAdmin: !!user.is_admin,
    napoMenu: hasNapoAccess(user.email),
    mensaMenu: hasMensaAccess(user.email),
  });
});

// Migration endpoint: upload localStorage data
router.post('/migrate', requireAuth, (req, res) => {
  try {
    const { meals, plan, defaultServings } = req.body;

    const migrate = db.transaction(() => {
      // Update default servings
      if (defaultServings != null) {
        db.prepare('UPDATE users SET default_servings = ? WHERE id = ?')
          .run(defaultServings, req.userId);
      }

      // Insert meals. Ids come from the client, so they must be safe (they end up in file names)
      // and only ids that really belong to this user may be referenced by the plan entries below.
      const ownMealIds = new Set();
      if (Array.isArray(meals)) {
        const insertMeal = db.prepare(`
          INSERT OR IGNORE INTO meals (id, user_id, name, ingredients, default_servings, starred, recipe_url, comment, recipe_text)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const ownerOf = db.prepare('SELECT user_id FROM meals WHERE id = ?');
        for (const meal of meals) {
          if (!meal || typeof meal.id !== 'string' || !SAFE_MEAL_ID.test(meal.id) || typeof meal.name !== 'string') continue;
          insertMeal.run(
            meal.id,
            req.userId,
            meal.name,
            JSON.stringify(meal.ingredients || []),
            meal.defaultServings || 2,
            meal.starred ? 1 : 0,
            meal.recipeUrl || null,
            meal.comment || null,
            meal.recipeText || null
          );
          if (ownerOf.get(meal.id)?.user_id === req.userId) ownMealIds.add(meal.id);
        }
      }

      // Create a meal plan and insert entries
      if (plan && plan.startDate && plan.endDate && Array.isArray(plan.entries)) {
        const planResult = db.prepare(
          'INSERT INTO meal_plans (user_id, name, start_date, end_date) VALUES (?, ?, ?, ?)'
        ).run(req.userId, 'Importierter Plan', plan.startDate, plan.endDate);

        const planId = planResult.lastInsertRowid;

        const insertEntry = db.prepare(`
          INSERT OR IGNORE INTO meal_plan_entries (plan_id, date, meal_type, meal_id, servings, enabled)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        for (const entry of plan.entries) {
          if (!entry || !ownMealIds.has(entry.mealId)) continue;
          insertEntry.run(
            planId,
            entry.date,
            entry.mealType,
            entry.mealId,
            entry.servings || 2,
            entry.enabled ? 1 : 0
          );
        }
      }
    });

    migrate();

    res.json({ ok: true });
  } catch (err) {
    console.error('Migration error:', err);
    res.status(500).json({ error: 'Migration fehlgeschlagen' });
  }
});

export default router;
