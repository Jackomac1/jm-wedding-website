'use strict';

require('dotenv').config();

const express = require('express');
const session = require('express-session');
const bcrypt  = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const multer      = require('multer');
const { Resend }  = require('resend');
const archiver    = require('archiver');
const axios       = require('axios');
const path    = require('path');
const fs      = require('fs');

const app  = express();
const PORT = process.env.PORT || 3000;

// ---------------------------------------------------------------------------
// JSON "database" — stored in data/db.json
// ---------------------------------------------------------------------------
// DATA_DIR, when set, points at a persistent Railway Volume mount (e.g. /data)
// so db.json/Images/audio survive redeploys instead of resetting with the
// container's ephemeral filesystem. Falls back to the old __dirname-relative
// paths when unset, so local dev is unaffected.
const persistRoot = process.env.DATA_DIR || __dirname;
const dataDir   = path.join(persistRoot, 'data');
const dbFile    = path.join(dataDir, 'db.json');
const imagesDir = path.join(persistRoot, 'Images');
const audioDir  = path.join(persistRoot, 'audio');

if (!fs.existsSync(dataDir))   fs.mkdirSync(dataDir,   { recursive: true });
if (!fs.existsSync(imagesDir)) fs.mkdirSync(imagesDir, { recursive: true });
if (!fs.existsSync(audioDir))  fs.mkdirSync(audioDir,  { recursive: true });

function readDb() {
  if (!fs.existsSync(dbFile)) return null;
  return JSON.parse(fs.readFileSync(dbFile, 'utf8'));
}

// Crash-safe save: write the whole file to a temporary copy, flush it to disk, then swap it
// in with a rename (atomic on the same disk). If the server stops mid-save, db.json is either
// the old version or the new one, never half-written.
function writeDb(data) {
  const tmp = dbFile + '.tmp';
  const fd  = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, JSON.stringify(data, null, 2), null, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, dbFile);
}

function getDb() {
  let db = readDb();
  let changed = false;

  if (!db) {
    const sitePassword  = process.env.SITE_PASSWORD  || 'wedding2025';
    const adminPassword = process.env.ADMIN_PASSWORD || 'admin123';
    db = {
      settings: {
        rsvp_open:      false,
        site_password:  bcrypt.hashSync(sitePassword,  12),
        admin_password: bcrypt.hashSync(adminPassword, 12)
      },
      rsvps:       [],
      guestTokens: []
    };
    changed = true;
    console.log('Created fresh database at', dbFile);
  }

  // Migrate: add gallery if missing
  if (!db.gallery) {
    db.gallery = [];
    changed = true;
  }

  // Migrate: add weddingParty if missing
  if (!db.weddingParty) {
    db.weddingParty = {
      bridal: [
        { slot: 'moh-1',        role: 'Maid of Honour', name: '', description: '', photo: null },
        { slot: 'moh-2',        role: 'Maid of Honour', name: '', description: '', photo: null },
        { slot: 'bridesmaid-1', role: 'Bridesmaid',     name: '', description: '', photo: null },
        { slot: 'bridesmaid-2', role: 'Bridesmaid',     name: '', description: '', photo: null },
        { slot: 'bridesmaid-3', role: 'Bridesmaid',     name: '', description: '', photo: null },
        { slot: 'bridesmaid-4', role: 'Bridesmaid',     name: '', description: '', photo: null },
        { slot: 'bridesmaid-5', role: 'Bridesmaid',     name: '', description: '', photo: null }
      ],
      groomsmen: [
        { slot: 'bestman-1',   role: 'Best Man',  name: '', description: '', photo: null },
        { slot: 'bestman-2',   role: 'Best Man',  name: '', description: '', photo: null },
        { slot: 'groomsman-1', role: 'Groomsman', name: '', description: '', photo: null },
        { slot: 'groomsman-2', role: 'Groomsman', name: '', description: '', photo: null },
        { slot: 'groomsman-3', role: 'Groomsman', name: '', description: '', photo: null },
        { slot: 'groomsman-4', role: 'Groomsman', name: '', description: '', photo: null },
        { slot: 'groomsman-5', role: 'Groomsman', name: '', description: '', photo: null }
      ]
    };
    changed = true;
  }

  // Migrate: add scheduleEvents if missing
  if (!db.scheduleEvents) {
    db.scheduleEvents = [
      {
        id: 1, slug: 'welcome-reception',
        title: 'Welcome Reception', time: 'Evening',
        dayLabel: 'Day One', dayDate: 'Friday, August 27, 2027', dayOrder: 1, sortOrder: 1,
        description: 'Details coming soon. Stay tuned!',
        venue: 'Location TBD', address: 'Details coming soon.', mapsUrl: '',
        showOnRsvp: true, rsvpLabel: 'Welcome Reception'
      },
      {
        id: 2, slug: 'rehearsal-dinner',
        title: 'Rehearsal Dinner', time: 'Evening',
        dayLabel: 'Day One', dayDate: 'Friday, August 27, 2027', dayOrder: 1, sortOrder: 2,
        description: 'Details coming soon. Stay tuned!',
        venue: 'Location TBD', address: 'Details coming soon.', mapsUrl: '',
        showOnRsvp: true, rsvpLabel: 'Rehearsal Dinner'
      },
      {
        id: 3, slug: 'saturday-activities',
        title: 'Activities & Exploring', time: 'All Day',
        dayLabel: 'Day Two', dayDate: 'Saturday, August 28, 2027', dayOrder: 2, sortOrder: 1,
        description: 'Details coming soon. Stay tuned!',
        venue: 'Location TBD', address: 'Details coming soon.', mapsUrl: '',
        showOnRsvp: true, rsvpLabel: 'Activities & Exploring'
      },
      {
        id: 4, slug: 'doors-open',
        title: 'Doors Open — Guest Arrival', time: '3:30 PM',
        dayLabel: 'Day Three — The Big Day', dayDate: 'Sunday, August 29, 2027', dayOrder: 3, sortOrder: 1,
        description: 'Stewart Creek Golf & Country Club\n4100 Stewart Creek Dr, Canmore, AB\n\nPlease arrive and find your seat before the ceremony begins. Ushers will be on hand to help.',
        venue: 'Stewart Creek Golf & Country Club', address: '4100 Stewart Creek Dr\nCanmore, AB T1W 2V3',
        mapsUrl: 'https://www.google.com/maps/search/?api=1&query=4100+Stewart+Creek+Dr+Canmore+AB+T1W+2V3',
        showOnRsvp: false, rsvpLabel: ''
      },
      {
        id: 5, slug: 'wedding',
        title: 'Ceremony', time: '4:00 PM',
        dayLabel: 'Day Three — The Big Day', dayDate: 'Sunday, August 29, 2027', dayOrder: 3, sortOrder: 2,
        description: 'Stewart Creek Golf & Country Club\n\nJack and Maja say "I Do." Approximately 30-45 minutes.',
        venue: 'Stewart Creek Golf & Country Club', address: '4100 Stewart Creek Dr\nCanmore, AB T1W 2V3',
        mapsUrl: 'https://www.google.com/maps/search/?api=1&query=4100+Stewart+Creek+Dr+Canmore+AB+T1W+2V3',
        showOnRsvp: true, rsvpLabel: 'Ceremony & Reception'
      },
      {
        id: 6, slug: 'photos-mingling',
        title: 'Photos & Mingling', time: '5:00 PM',
        dayLabel: 'Day Three — The Big Day', dayDate: 'Sunday, August 29, 2027', dayOrder: 3, sortOrder: 3,
        description: 'Make your way to Bridgette Bar Canmore for the start of the evening. Rideshares and personal vehicles welcome.',
        venue: 'Bridgette Bar Canmore', address: '1030 Spring Creek Dr\nCanmore, AB T1W 0C8',
        mapsUrl: 'https://www.google.com/maps/search/?api=1&query=1030+Spring+Creek+Dr+Canmore+AB+T1W+0C8',
        showOnRsvp: false, rsvpLabel: ''
      },
      {
        id: 7, slug: 'cocktail-hour',
        title: 'Cocktail Hour', time: '5:30 PM',
        dayLabel: 'Day Three — The Big Day', dayDate: 'Sunday, August 29, 2027', dayOrder: 3, sortOrder: 4,
        description: 'Bridgette Bar Canmore\n1030 Spring Creek Dr, Canmore, AB\n\nDrinks, appetizers, and good company.',
        venue: 'Bridgette Bar Canmore', address: '1030 Spring Creek Dr\nCanmore, AB T1W 0C8',
        mapsUrl: 'https://www.google.com/maps/search/?api=1&query=1030+Spring+Creek+Dr+Canmore+AB+T1W+0C8',
        showOnRsvp: false, rsvpLabel: ''
      },
      {
        id: 8, slug: 'dinner-speeches',
        title: 'Dinner & Speeches', time: '6:30 PM',
        dayLabel: 'Day Three — The Big Day', dayDate: 'Sunday, August 29, 2027', dayOrder: 3, sortOrder: 5,
        description: 'Bridgette Bar Canmore\n\nSit-down dinner with toasts from the wedding party.',
        venue: 'Bridgette Bar Canmore', address: '1030 Spring Creek Dr\nCanmore, AB T1W 0C8',
        mapsUrl: 'https://www.google.com/maps/search/?api=1&query=1030+Spring+Creek+Dr+Canmore+AB+T1W+0C8',
        showOnRsvp: false, rsvpLabel: ''
      },
      {
        id: 9, slug: 'dancing',
        title: 'Dancing & Celebration', time: 'Evening',
        dayLabel: 'Day Three — The Big Day', dayDate: 'Sunday, August 29, 2027', dayOrder: 3, sortOrder: 6,
        description: 'Bridgette Bar Canmore\n\nThe dance floor opens. Celebrate with us all night long.',
        venue: 'Bridgette Bar Canmore', address: '1030 Spring Creek Dr\nCanmore, AB T1W 0C8',
        mapsUrl: 'https://www.google.com/maps/search/?api=1&query=1030+Spring+Creek+Dr+Canmore+AB+T1W+0C8',
        showOnRsvp: false, rsvpLabel: ''
      },
      {
        id: 10, slug: 'last-dance',
        title: 'Last Dance', time: '1:00 AM',
        dayLabel: 'Day Three — The Big Day', dayDate: 'Sunday, August 29, 2027', dayOrder: 3, sortOrder: 7,
        description: 'The night wraps up at 1:00 AM. Thank you for celebrating with us — we cannot wait to dance with you.',
        venue: 'Bridgette Bar Canmore', address: '1030 Spring Creek Dr\nCanmore, AB T1W 0C8',
        mapsUrl: 'https://www.google.com/maps/search/?api=1&query=1030+Spring+Creek+Dr+Canmore+AB+T1W+0C8',
        showOnRsvp: false, rsvpLabel: ''
      },
      {
        id: 11, slug: 'farewell-brunch',
        title: 'Farewell Brunch', time: 'Morning',
        dayLabel: 'Day Four', dayDate: 'Monday, August 30, 2027', dayOrder: 4, sortOrder: 1,
        description: 'Details coming soon. Stay tuned!',
        venue: 'Location TBD', address: 'Details coming soon.', mapsUrl: '',
        showOnRsvp: true, rsvpLabel: 'Farewell Brunch'
      }
    ];
    changed = true;
  }

  // Migrate: add music settings if missing
  if (!db.music) {
    db.music = { enabled: false, source: null, filename: null, previewUrl: null, trackName: '', artist: '', albumArt: '', displayName: '' };
    changed = true;
  }
  // Migrate: ensure spotify fields exist on older records
  if (db.music && db.music.source === undefined) {
    db.music.source     = db.music.filename ? 'upload' : null;
    db.music.previewUrl = db.music.previewUrl || null;
    db.music.trackName  = db.music.trackName  || '';
    db.music.artist     = db.music.artist     || '';
    db.music.albumArt   = db.music.albumArt   || '';
    changed = true;
  }

  // Migrate: add detail sections and cards if missing
  if (!db.detailSections) {
    db.detailSections = [
      { id: 1, label: 'Mark Your Calendar', title: 'The Celebration',    subtitle: '', styleClass: 'section',             sortOrder: 1 },
      { id: 2, label: 'Good to Know',       title: 'Additional Details', subtitle: '', styleClass: 'section',             sortOrder: 2 },
      { id: 3, label: 'Logistics',          title: 'Getting There',      subtitle: '', styleClass: 'section section-alt', sortOrder: 3 }
    ];
    changed = true;
  }

  if (!db.detailCards) {
    db.detailCards = [
      { id: 1,  sectionId: 1, sortOrder: 1, badge: 'Ceremony',        title: 'The Wedding Ceremony',  body: '**Date:** Sunday, August 29, 2027\n**Time:** 4:00 PM\n**Venue:** Stewart Creek Golf & Country Club\n**Address:** 4100 Stewart Creek Dr, Canmore, AB T1W 2V3',                                                                                                                                                          note: 'Please arrive 15–20 minutes before the ceremony begins to be seated comfortably.',                                                                                                                                             showDresscodePhoto: false },
      { id: 2,  sectionId: 1, sortOrder: 2, badge: 'Reception',       title: 'The Reception',         body: '**Date:** Sunday, August 29, 2027\n**Cocktail Hour:** 5:30 PM\n**Dinner & Dancing:** 6:30 PM\n**End Time:** 1:00 AM\n**Venue:** Bridgette Bar Canmore\n**Address:** 1030 Spring Creek Dr, Canmore, AB T1W 0C8',                                                                                                        note: 'Join us after the ceremony for cocktails, dinner, toasts, dancing, and celebrating — we plan to have the best night of our lives!',                                                                                             showDresscodePhoto: false },
      { id: 3,  sectionId: 1, sortOrder: 3, badge: 'Attire',          title: 'Dress Code',            body: '**Colourful Garden Soirée**',                                                                                                                                                                                                                                                                                            note: 'Bright colours, joyful florals, and elevated garden-party looks; garden-inspired outfits with a dressy feel are encouraged.',                                                                                                   showDresscodePhoto: true  },
      { id: 4,  sectionId: 2, sortOrder: 1, badge: 'Drinks',          title: '',                      body: "We're delighted to host you for welcome drinks at the ceremony, followed by wine service with dinner and three additional drinks to enjoy as the celebration continues. A cash bar will be available throughout the evening for any further refreshments.",                                                                note: "We can't wait to raise a glass with you.",                                                                                                                                                                                       showDresscodePhoto: false },
      { id: 5,  sectionId: 2, sortOrder: 2, badge: 'Coming Soon',     title: 'More Details',          body: '',                                                                                                                                                                                                                                                                                                                       note: 'Information coming soon.',                                                                                                                                                                                                       showDresscodePhoto: false },
      { id: 6,  sectionId: 2, sortOrder: 3, badge: 'Coming Soon',     title: 'More Details',          body: '',                                                                                                                                                                                                                                                                                                                       note: 'Information coming soon.',                                                                                                                                                                                                       showDresscodePhoto: false },
      { id: 7,  sectionId: 2, sortOrder: 4, badge: 'Important Notes', title: 'Guests & Children',     body: 'Children are very welcome to join us for Friday night drinks, Saturday brunch, and daytime activities (including golf and the spa, noting that some activities may have age restrictions). Due to venue age restrictions, guests under the age of 16 are unable to attend the Sunday wedding celebrations.',              note: "We kindly ask that attendance be limited to those named on the invitation, as we are unfortunately unable to accommodate additional guests or plus ones. Thank you so much for your understanding, and we can't wait to celebrate with you.", showDresscodePhoto: false },
      { id: 8,  sectionId: 3, sortOrder: 1, badge: 'By Car',          title: 'Parking',               body: 'Parking is available at Stewart Creek Golf & Country Club. Please park on the far end of the lot to avoid overcrowding near the ceremony tent.',                                                                                                                                                                         note: '',                                                                                                                                                                                                                               showDresscodePhoto: false },
      { id: 9,  sectionId: 3, sortOrder: 2, badge: 'Getting Around',  title: 'Rideshare & Taxis',     body: 'Rideshares and taxis are available in Canmore. We encourage guests staying at nearby hotels to rideshare to the ceremony so everyone can enjoy the evening without worrying about driving.',                                                                                                                              note: '',                                                                                                                                                                                                                               showDresscodePhoto: false },
      { id: 10, sectionId: 3, sortOrder: 3, badge: 'The Town',        title: 'Canmore, Alberta',      body: "Nestled in the Rocky Mountains, Canmore is a stunning mountain town just 20 minutes from Banff. Come early and explore — there's no shortage of hiking, scenery, and great restaurants to enjoy before the big day.",                                                                                                    note: '',                                                                                                                                                                                                                               showDresscodePhoto: false }
    ];
    changed = true;
  }

  // Migrate: add accommodations if missing
  if (!db.accommodations) {
    db.accommodations = [
      {
        id: 1, sortOrder: 1,
        name: 'The Malcolm Hotel',
        badge: 'Recommended · ~500m from ceremony',
        description: 'Our top recommendation for guests. Located just a short walk from Stewart Creek Golf & Country Club, right in the heart of Canmore.',
        discountCode: '',
        link: '',
        directionsUrl: ''
      }
    ];
    changed = true;
  }

  // Migrate: add guest list if missing
  if (!db.guestList) { db.guestList = []; changed = true; }
  if (!db.parties)   { db.parties   = []; changed = true; }
  if (db.settings.rsvp_guest_deadline === undefined) {
    db.settings.rsvp_guest_deadline = null;
    changed = true;
  }

  // Migrate: add in-place content overrides if missing
  if (!db.content) { db.content = {}; changed = true; }

  // Migrate: add editable email templates if missing
  if (!db.emailTemplates) {
    db.emailTemplates = {
      attending: {
        subject: "We can't wait to see you there! — Jack & Maja's Wedding",
        message: "We are so thrilled that you can join us to celebrate! If you have any questions in the meantime, please don't hesitate to reach out through the website."
      },
      declined: {
        subject: "Thank you for letting us know — Jack & Maja's Wedding",
        message: "We completely understand and will miss you on the day. Thank you so much for taking the time to let us know."
      },
      reminder: {
        subject: "We can't wait to see you there! — Jack & Maja's Wedding",
        message: "Just a friendly reminder that our big day is getting closer! We can't wait to celebrate with you in Canmore."
      }
    };
    changed = true;
  }

  // Migrate: add editable wedding details shown in the attending/reminder emails
  if (!db.emailDetails) {
    db.emailDetails = {
      ceremonyDate:        'Sunday, August 29, 2027',
      ceremonyTime:        '4:00 PM',
      ceremonyVenue:       'Stewart Creek Golf & Country Club',
      ceremonyAddress:     '4100 Stewart Creek Dr, Canmore, AB T1W 2V3',
      cocktailTime:        '5:30 PM',
      receptionDinnerTime: '6:30 PM',
      receptionEndTime:    '1:00 AM',
      receptionVenue:      'Bridgette Bar Canmore',
      receptionAddress:    '1030 Spring Creek Dr, Canmore, AB T1W 0C8',
      dressCode:           'Garden Party Chic'
    };
    changed = true;
  }

  if (changed) writeDb(db);
  return db;
}

// ---------------------------------------------------------------------------
// Guest-list helpers
// ---------------------------------------------------------------------------
function parseCsvLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { current += '"'; i++; }
      else { inQuotes = !inQuotes; }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]).map(h => h.toLowerCase().replace(/['"]/g, '').trim());
  return lines.slice(1)
    .map(line => {
      const vals = parseCsvLine(line);
      const row  = {};
      headers.forEach((h, i) => { row[h] = (vals[i] || '').replace(/^["']|["']$/g, '').trim(); });
      return row;
    })
    .filter(row => Object.values(row).some(v => v));
}

function fuzzyScore(name, query) {
  const n = name.toLowerCase().trim();
  const q = query.toLowerCase().trim();
  if (!q) return 0;
  if (n === q)           return 100;
  if (n.startsWith(q))   return 90;
  if (n.includes(q))     return 70;
  const qWords = q.split(/\s+/);
  const nWords = n.split(/\s+/);
  let score = 0;
  for (const qw of qWords) {
    if (qw.length < 2) continue;
    for (const nw of nWords) {
      if (nw === qw)           { score += 25; break; }
      if (nw.startsWith(qw))   { score += 15; break; }
    }
  }
  return score;
}

// Initialise on startup
getDb();

// ---------------------------------------------------------------------------
// File upload (multer)
// ---------------------------------------------------------------------------
const upload = multer({
  storage: multer.diskStorage({
    destination: imagesDir,
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
      cb(null, `_tmp-${Date.now()}${ext}`);
    }
  }),
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) return cb(null, true);
    cb(new Error('Only image files are allowed'));
  },
  limits: { fileSize: 15 * 1024 * 1024 } // 15 MB
});

const musicUpload = multer({
  storage: multer.diskStorage({
    destination: audioDir,
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase() || '.mp3';
      cb(null, `site-music${ext}`);
    }
  }),
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('audio/')) return cb(null, true);
    cb(new Error('Only audio files are allowed'));
  },
  limits: { fileSize: 30 * 1024 * 1024 } // 30 MB
});

const csvUpload = multer({
  storage: multer.memoryStorage(),
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === 'text/csv' ||
        file.mimetype === 'application/vnd.ms-excel' ||
        file.originalname.toLowerCase().endsWith('.csv')) return cb(null, true);
    cb(new Error('CSV files only'));
  },
  limits: { fileSize: 5 * 1024 * 1024 }
});

// Site photo slot → filename map
const SITE_PHOTO_SLOTS = {
  home:            'photo-home.jpg',
  details:         'photo-details.jpg',
  rsvp:            'photo-rsvp.jpg',
  registry:        'photo-registry.jpg',
  contact:         'photo-contact.jpg',
  dresscode:       'photo-dresscode.jpg',
  'home-mobile':     'photo-home-mobile.jpg',
  'details-mobile':  'photo-details-mobile.jpg',
  'rsvp-mobile':     'photo-rsvp-mobile.jpg',
  'registry-mobile': 'photo-registry-mobile.jpg',
  'contact-mobile':  'photo-contact-mobile.jpg'
};

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(session({
  secret:            process.env.SESSION_SECRET || 'fallback-dev-secret-change-me',
  resave:            false,
  saveUninitialized: false,
  cookie: { secure: false, maxAge: 1000 * 60 * 60 * 24 }
}));

app.use('/CSS',    express.static(path.join(__dirname, 'CSS')));
app.use('/JS',     express.static(path.join(__dirname, 'JS')));
app.use('/Images', express.static(imagesDir));
app.use('/assets', express.static(path.join(__dirname, 'assets')));
app.use('/audio',  express.static(audioDir));

// ---------------------------------------------------------------------------
// Auth middleware
// ---------------------------------------------------------------------------
function requireSiteAuth(req, res, next) {
  // Admin implies guest access (one-directional) so the admin can browse and edit
  // real guest pages without a separate site-password login. requireAdminAuth is
  // untouched, and /enter's own redirect check below intentionally still keys off
  // siteAuthenticated only, so an admin-only session can still open /enter to view it.
  if (req.session && (req.session.siteAuthenticated || req.session.adminAuthenticated)) return next();
  res.redirect('/enter');
}

// Same check as requireSiteAuth, but for API calls: answers 401 JSON instead of redirecting,
// so the RSVP page can send the guest back to the password page.
function requireSiteAuthApi(req, res, next) {
  if (req.session && (req.session.siteAuthenticated || req.session.adminAuthenticated)) return next();
  res.status(401).json({ error: 'Please enter the website password again.' });
}

function requireAdminAuth(req, res, next) {
  if (req.session && req.session.adminAuthenticated) return next();
  res.redirect('/admin/login');
}

// ---------------------------------------------------------------------------
// Page routes
// ---------------------------------------------------------------------------
app.get('/', (req, res) => res.redirect('/enter'));

app.get('/enter', (req, res) => {
  if (req.session && req.session.siteAuthenticated) return res.redirect('/home');
  res.sendFile(path.join(__dirname, 'enter.html'));
});

app.get('/home',         requireSiteAuth, (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/details',      requireSiteAuth, (req, res) => res.sendFile(path.join(__dirname, 'details.html')));
app.get('/rsvp',         requireSiteAuth, (req, res) => res.sendFile(path.join(__dirname, 'rsvp.html')));
app.get('/gallery',      requireSiteAuth, (req, res) => res.sendFile(path.join(__dirname, 'gallery.html')));
app.get('/schedule',     requireSiteAuth, (req, res) => res.sendFile(path.join(__dirname, 'schedule.html')));
// Registry, Contact, and Wedding Party pages removed 2026-08-25 — routes and nav
// links removed but registry.html/contact.html/wedding-party.html stay on disk,
// same treatment as our-story.html/faq.html. /api/contact, /api/party, and
// /api/admin/party* are left intact (contact form API + admin's Wedding Party
// bio editor still work, just nothing guest-facing links to them anymore).

app.get('/admin/login', (req, res) => {
  if (req.session && req.session.adminAuthenticated) return res.redirect('/admin/dashboard');
  res.sendFile(path.join(__dirname, 'admin', 'login.html'));
});

app.get('/admin',              requireAdminAuth, (req, res) => res.redirect('/admin/dashboard'));
app.get('/admin/dashboard',    requireAdminAuth, (req, res) => res.sendFile(path.join(__dirname, 'admin', 'dashboard.html')));
app.get('/admin/photos',       requireAdminAuth, (req, res) => res.sendFile(path.join(__dirname, 'admin', 'photos.html')));
app.get('/admin/schedule',         requireAdminAuth, (req, res) => res.sendFile(path.join(__dirname, 'admin', 'schedule.html')));
app.get('/admin/accommodations',   requireAdminAuth, (req, res) => res.sendFile(path.join(__dirname, 'admin', 'accommodations.html')));
app.get('/admin/details',          requireAdminAuth, (req, res) => res.sendFile(path.join(__dirname, 'admin', 'details.html')));
app.get('/admin/guestlist',        requireAdminAuth, (req, res) => res.sendFile(path.join(__dirname, 'admin', 'guestlist.html')));
app.get('/admin/emails',           requireAdminAuth, (req, res) => res.sendFile(path.join(__dirname, 'admin', 'emails.html')));

// ---------------------------------------------------------------------------
// API — authentication
// ---------------------------------------------------------------------------
app.post('/api/auth/site', (req, res) => {
  const { password } = req.body;
  if (!password) return res.status(400).json({ error: 'Password required' });

  const db = getDb();
  if (!bcrypt.compareSync(password, db.settings.site_password)) {
    return res.status(401).json({ error: 'Incorrect password' });
  }

  req.session.siteAuthenticated = true;
  res.json({ success: true });
});

app.post('/api/auth/logout', (req, res) => {
  req.session.siteAuthenticated = false;
  res.json({ success: true });
});

app.post('/api/admin/auth', (req, res) => {
  const { password } = req.body;
  if (!password) return res.status(400).json({ error: 'Password required' });

  const db = getDb();
  if (!bcrypt.compareSync(password, db.settings.admin_password)) {
    return res.status(401).json({ error: 'Incorrect password' });
  }

  req.session.adminAuthenticated = true;
  res.json({ success: true });
});

app.post('/api/admin/logout', (req, res) => {
  req.session.adminAuthenticated = false;
  res.json({ success: true });
});

// ---------------------------------------------------------------------------
// Phone push notifications (ntfy.sh) — fire-and-forget, never blocks a response
// ---------------------------------------------------------------------------
function sendRsvpNotification(title, message) {
  if (!process.env.NTFY_TOPIC) return;
  axios.post('https://ntfy.sh/', {
    topic:   process.env.NTFY_TOPIC,
    title,
    message,
    tags:    ['tada']
  }).catch(err => console.error('ntfy notification failed:', err.message));
}

// ---------------------------------------------------------------------------
// Mailer (Resend)
// ---------------------------------------------------------------------------
const resend = new Resend(process.env.RESEND_API_KEY);

function escEmail(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildRsvpEmailHtml({ partyName, members, events, dietary, siteUrl, isReminder, customMessage = '', emailDetails = {} }) {
  const attending = members.filter(m => m.status === 'attending');
  const declined  = members.filter(m => m.status !== 'attending');

  // Collect plus-one rows for attending
  const attendingRows = [];
  members.forEach(m => {
    if (m.status === 'attending') {
      attendingRows.push(`<li style="margin-bottom:4px;"><strong style="color:#3D6B4D;">${escEmail(m.name)}</strong></li>`);
    }
    if (m.plusOneAllowed && m.plusOneStatus === 'attending') {
      const poName = m.plusOneName ? escEmail(m.plusOneName) : 'Plus One';
      attendingRows.push(`<li style="margin-bottom:4px;"><strong style="color:#3D6B4D;">${poName}</strong></li>`);
    }
  });
  const declinedRows = [];
  members.forEach(m => {
    if (m.status !== 'attending') {
      declinedRows.push(`<li style="margin-bottom:4px;color:#6b7280;">${escEmail(m.name)}</li>`);
    }
    if (m.plusOneAllowed && m.plusOneStatus && m.plusOneStatus !== 'attending') {
      const poName = m.plusOneName ? escEmail(m.plusOneName) : 'Plus One';
      declinedRows.push(`<li style="margin-bottom:4px;color:#6b7280;">${poName}</li>`);
    }
  });

  const someAttending = attending.length > 0 || members.some(m => m.plusOneAllowed && m.plusOneStatus === 'attending');

  let headline;
  if (isReminder) {
    headline = "We can't wait to see you there!";
  } else if (someAttending) {
    headline = "Thank you for your RSVP — we can't wait to see you!";
  } else {
    headline = "Thank you for letting us know.";
  }

  const eventItems = events.length
    ? events.map(e => `<li style="margin-bottom:4px;">${escEmail(e)}</li>`).join('')
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RSVP Confirmation — Jack &amp; Maja</title></head>
<body style="margin:0;padding:0;background:#F5E6D3;font-family:Arial,Helvetica,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F5E6D3;min-height:100vh;">
  <tr><td align="center" style="padding:40px 16px;">
    <table width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;">

      <!-- Header -->
      <tr>
        <td style="background:#3D6B4D;text-align:center;padding:36px 40px 24px;">
          <div style="font-family:Georgia,serif;font-style:italic;font-size:38px;color:#F5E6D3;line-height:1.1;">J &amp; M</div>
          <div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#A9BEDD;text-transform:uppercase;letter-spacing:0.15em;margin-top:8px;">Jack &amp; Maja's Wedding</div>
        </td>
      </tr>

      <!-- Pink accent bar -->
      <tr><td style="background:#5C1B3B;height:4px;font-size:1px;line-height:1px;">&nbsp;</td></tr>

      <!-- White body card -->
      <tr>
        <td style="background:#ffffff;padding:40px;">

          <h1 style="font-family:Georgia,serif;font-size:24px;color:#3D6B4D;margin:0 0 16px;font-weight:normal;">${escEmail(headline)}</h1>
          <p style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#6b7280;margin:0 0 ${customMessage ? '16px' : '24px'};">Dear ${escEmail(partyName)},</p>
          ${customMessage ? `<p style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#374151;line-height:1.65;margin:0 0 24px;">${escEmail(customMessage)}</p>` : ''}

          <!-- Divider -->
          <table width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-top:2px solid #A9BEDD;font-size:1px;line-height:1px;">&nbsp;</td></tr></table>

          <!-- RSVP Section -->
          <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;">
            <tr><td><p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#5C1B3B;text-transform:uppercase;letter-spacing:0.12em;font-weight:bold;margin:0 0 16px;">Your RSVP</p></td></tr>
            ${attendingRows.length ? `
            <tr><td style="padding-bottom:12px;">
              <p style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#3D6B4D;font-weight:bold;margin:0 0 6px;">Attending</p>
              <ul style="margin:0;padding:0 0 0 20px;font-family:Arial,Helvetica,sans-serif;font-size:13px;">${attendingRows.join('')}</ul>
            </td></tr>` : ''}
            ${declinedRows.length ? `
            <tr><td style="padding-bottom:12px;">
              <p style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#6b7280;font-weight:bold;margin:0 0 6px;">Unable to Attend</p>
              <ul style="margin:0;padding:0 0 0 20px;font-family:Arial,Helvetica,sans-serif;font-size:13px;">${declinedRows.join('')}</ul>
            </td></tr>` : ''}
            ${eventItems ? `
            <tr><td style="padding-bottom:12px;">
              <p style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#3D6B4D;font-weight:bold;margin:0 0 6px;">Events You're Joining</p>
              <ul style="margin:0;padding:0 0 0 20px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#1f2937;">${eventItems}</ul>
            </td></tr>` : ''}
            ${dietary ? `
            <tr><td style="padding-bottom:12px;">
              <p style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#3D6B4D;font-weight:bold;margin:0 0 4px;">Dietary Restrictions Noted</p>
              <p style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#1f2937;margin:0;">${escEmail(dietary)}</p>
            </td></tr>` : ''}
          </table>

          ${someAttending ? `
          <!-- Divider -->
          <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:8px;"><tr><td style="border-top:2px solid #A9BEDD;font-size:1px;line-height:1px;">&nbsp;</td></tr></table>

          <!-- Wedding Details Section -->
          <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;">
            <tr><td><p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#5C1B3B;text-transform:uppercase;letter-spacing:0.12em;font-weight:bold;margin:0 0 16px;">Wedding Details</p></td></tr>
            <tr>
              <td style="padding-bottom:14px;vertical-align:top;width:140px;">
                <p style="font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#3D6B4D;text-transform:uppercase;letter-spacing:0.08em;font-weight:bold;margin:0 0 3px;">Ceremony</p>
              </td>
              <td style="padding-bottom:14px;vertical-align:top;">
                <p style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#1f2937;margin:0;">${escEmail(emailDetails.ceremonyDate)} at ${escEmail(emailDetails.ceremonyTime)}</p>
                <p style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#1f2937;margin:2px 0 0;">${escEmail(emailDetails.ceremonyVenue)}</p>
                <p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#6b7280;margin:2px 0 0;">${escEmail(emailDetails.ceremonyAddress)}</p>
              </td>
            </tr>
            <tr>
              <td style="padding-bottom:14px;vertical-align:top;width:140px;">
                <p style="font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#3D6B4D;text-transform:uppercase;letter-spacing:0.08em;font-weight:bold;margin:0 0 3px;">Cocktail Hour</p>
              </td>
              <td style="padding-bottom:14px;vertical-align:top;">
                <p style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#1f2937;margin:0;">${escEmail(emailDetails.cocktailTime)}</p>
              </td>
            </tr>
            <tr>
              <td style="padding-bottom:14px;vertical-align:top;width:140px;">
                <p style="font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#3D6B4D;text-transform:uppercase;letter-spacing:0.08em;font-weight:bold;margin:0 0 3px;">Reception</p>
              </td>
              <td style="padding-bottom:14px;vertical-align:top;">
                <p style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#1f2937;margin:0;">Dinner at ${escEmail(emailDetails.receptionDinnerTime)} &middot; End at ${escEmail(emailDetails.receptionEndTime)}</p>
                <p style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#1f2937;margin:2px 0 0;">${escEmail(emailDetails.receptionVenue)}</p>
                <p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#6b7280;margin:2px 0 0;">${escEmail(emailDetails.receptionAddress)}</p>
              </td>
            </tr>
            <tr>
              <td style="padding-bottom:14px;vertical-align:top;width:140px;">
                <p style="font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#3D6B4D;text-transform:uppercase;letter-spacing:0.08em;font-weight:bold;margin:0 0 3px;">Dress Code</p>
              </td>
              <td style="padding-bottom:14px;vertical-align:top;">
                <p style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#1f2937;margin:0;">${escEmail(emailDetails.dressCode)}</p>
              </td>
            </tr>
          </table>
          ` : ''}

          <!-- Divider -->
          <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:8px;"><tr><td style="border-top:2px solid #A9BEDD;font-size:1px;line-height:1px;">&nbsp;</td></tr></table>

          <!-- CTA Button -->
          <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:32px;"><tr><td align="center">
            <a href="${escEmail(siteUrl)}" style="display:inline-block;background:#5C1B3B;color:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:bold;text-decoration:none;padding:14px 32px;border-radius:6px;letter-spacing:0.04em;">Visit the Wedding Website</a>
          </td></tr></table>

        </td>
      </tr>

      <!-- Footer -->
      <tr>
        <td style="padding:28px 40px 40px;text-align:center;">
          <p style="font-family:Georgia,serif;font-style:italic;font-size:16px;color:#3D6B4D;margin:0 0 8px;">With love, Jack &amp; Maja</p>
          <p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#9ca3af;margin:0;">August 29, 2027 &middot; Canmore, Alberta</p>
        </td>
      </tr>

    </table>
  </td></tr>
</table>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// API — Contact form
// ---------------------------------------------------------------------------
app.post('/api/contact', async (req, res) => {
  const { name, email, message } = req.body;
  if (!name || !email || !message) {
    return res.status(400).json({ error: 'Name, email, and message are required.' });
  }

  try {
    await resend.emails.send({
      from:     'Wedding Website <noreply@majaandjack.ca>',
      to:       'majaandjack@gmail.com',
      reply_to: email,
      subject:  `Wedding website message from ${name}`,
      text:     `Name: ${name}\nEmail: ${email}\n\n${message}`
    });
    res.json({ success: true });
  } catch (err) {
    console.error('Contact email failed:', err.message);
    res.status(500).json({ error: 'Failed to send message. Please try emailing us directly.' });
  }
});

// ---------------------------------------------------------------------------
// Spotify
// ---------------------------------------------------------------------------
const SPOTIFY_SCOPES = 'playlist-modify-public playlist-modify-private';

async function getSpotifyAccessToken() {
  const db = getDb();
  const refreshToken = process.env.SPOTIFY_REFRESH_TOKEN || db.settings.spotifyRefreshToken;
  if (!refreshToken) throw new Error('Spotify not authorized');

  const response = await axios.post('https://accounts.spotify.com/api/token',
    new URLSearchParams({
      grant_type:    'refresh_token',
      refresh_token: refreshToken
    }),
    {
      headers: {
        'Content-Type':  'application/x-www-form-urlencoded',
        'Authorization': 'Basic ' + Buffer.from(
          process.env.SPOTIFY_CLIENT_ID + ':' + process.env.SPOTIFY_CLIENT_SECRET
        ).toString('base64')
      }
    }
  );
  console.log('Spotify token scopes:', response.data.scope);
  return response.data.access_token;
}

async function addTrackToPlaylist(trackUri) {
  const token = await getSpotifyAccessToken();
  await axios.post(
    `https://api.spotify.com/v1/playlists/${process.env.SPOTIFY_PLAYLIST_ID}/tracks`,
    { uris: [trackUri] },
    { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }
  );
}

// One-time admin auth to authorize Spotify
app.get('/api/spotify/auth', requireAdminAuth, (req, res) => {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id:     process.env.SPOTIFY_CLIENT_ID,
    scope:         SPOTIFY_SCOPES,
    redirect_uri:  `${process.env.SITE_URL}/api/spotify/callback`,
    show_dialog:   'true'
  });
  res.redirect(`https://accounts.spotify.com/authorize?${params}`);
});

app.get('/api/spotify/callback', requireAdminAuth, async (req, res) => {
  const { code, error } = req.query;
  if (error) return res.send(`Spotify auth error: ${error}`);

  try {
    const response = await axios.post('https://accounts.spotify.com/api/token',
      new URLSearchParams({
        grant_type:   'authorization_code',
        code,
        redirect_uri: `${process.env.SITE_URL}/api/spotify/callback`
      }),
      {
        headers: {
          'Content-Type':  'application/x-www-form-urlencoded',
          'Authorization': 'Basic ' + Buffer.from(
            process.env.SPOTIFY_CLIENT_ID + ':' + process.env.SPOTIFY_CLIENT_SECRET
          ).toString('base64')
        }
      }
    );

    const refreshToken = response.data.refresh_token;

    // Save to db for local use
    const db = getDb();
    db.settings.spotifyRefreshToken = refreshToken;
    writeDb(db);

    res.send(`
      <h2>Spotify authorized!</h2>
      <p>Add this as a Railway environment variable:</p>
      <p><strong>SPOTIFY_REFRESH_TOKEN</strong></p>
      <code style="display:block;padding:1rem;background:#f4f4f4;word-break:break-all;">${refreshToken}</code>
      <p>After adding it in Railway, redeploy and song requests will work.</p>
    `);
  } catch (err) {
    console.error('Spotify callback error:', err.response?.data || err.message);
    res.status(500).send('Failed to authorize Spotify. Check server logs.');
  }
});

// Diagnostic test endpoint
app.get('/api/spotify/test', requireAdminAuth, async (req, res) => {
  const result = { playlistId: process.env.SPOTIFY_PLAYLIST_ID };
  try {
    const token = await getSpotifyAccessToken();
    result.tokenOk = true;

    // Step 1: get current user
    const meRes = await axios.get('https://api.spotify.com/v1/me',
      { headers: { Authorization: `Bearer ${token}` } });
    result.userId = meRes.data.id;

    // Step 2: get playlist info
    const playlistRes = await axios.get(
      `https://api.spotify.com/v1/playlists/${process.env.SPOTIFY_PLAYLIST_ID}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    result.playlist = { name: playlistRes.data.name, owner: playlistRes.data.owner.id, public: playlistRes.data.public };

    // Step 3: try creating a brand new playlist
    const createRes = await fetch(
      `https://api.spotify.com/v1/users/${meRes.data.id}/playlists`,
      {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'API Write Test', public: false })
      }
    );
    const createData = await createRes.json();
    result.createStatus = createRes.status;
    result.createResult = createData.id || createData.error;

    // Step 4: add a track to existing playlist
    const addRes = await fetch(
      `https://api.spotify.com/v1/playlists/${process.env.SPOTIFY_PLAYLIST_ID}/tracks`,
      {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ uris: ['spotify:track:7tFiyTwD0nx5a1eklYtX2J'] })
      }
    );
    const addData = await addRes.json();
    result.addStatus = addRes.status;
    result.addResult = addData;

    res.json(result);
  } catch (err) {
    res.status(500).json({ ...result, error: err.message, details: err.response?.data });
  }
});

// Song search — used by RSVP form
app.get('/api/spotify/search', async (req, res) => {
  const { q } = req.query;
  if (!q || q.trim().length < 2) return res.json({ tracks: [] });

  try {
    const token = await getSpotifyAccessToken();
    const response = await axios.get('https://api.spotify.com/v1/search', {
      params:  { q, type: 'track', limit: 5 },
      headers: { Authorization: `Bearer ${token}` }
    });

    const tracks = response.data.tracks.items.map(t => ({
      uri:         t.uri,
      name:        t.name,
      artist:      t.artists.map(a => a.name).join(', '),
      image:       t.album.images[2]?.url || t.album.images[0]?.url || null,
      preview_url: t.preview_url || null
    }));

    res.json({ tracks });
  } catch (err) {
    console.error('Spotify search error:', err.response?.data || err.message);
    res.status(500).json({ error: 'Search failed' });
  }
});

// ---------------------------------------------------------------------------
// API — RSVP (public)
// ---------------------------------------------------------------------------
app.get('/api/rsvp/status', (req, res) => {
  const db = getDb();
  res.json({ isOpen: db.settings.rsvp_open === true });
});

// ---------------------------------------------------------------------------
// API — Gallery & Party (site-auth — for guest-facing pages)
// ---------------------------------------------------------------------------
app.get('/api/gallery', requireSiteAuth, (req, res) => {
  const db = getDb();
  res.json(db.gallery);
});

app.get('/api/party', requireSiteAuth, (req, res) => {
  const db = getDb();
  res.json(db.weddingParty);
});

// ---------------------------------------------------------------------------
// API — Schedule (public / site-auth)
// ---------------------------------------------------------------------------
app.get('/api/schedule', requireSiteAuth, (req, res) => {
  const db = getDb();
  const sorted = [...db.scheduleEvents].sort((a, b) => a.dayOrder - b.dayOrder || a.sortOrder - b.sortOrder);
  res.json(sorted);
});

// Events that appear on the RSVP form (no auth — needed before form submission)
app.get('/api/rsvp/events', (req, res) => {
  const db = getDb();
  const events = (db.scheduleEvents || [])
    .filter(e => e.showOnRsvp)
    .sort((a, b) => a.dayOrder - b.dayOrder || a.sortOrder - b.sortOrder);
  res.json(events);
});

// ---------------------------------------------------------------------------
// API — Admin: Schedule events CRUD
// ---------------------------------------------------------------------------
app.get('/api/admin/events', requireAdminAuth, (req, res) => {
  const db = getDb();
  const sorted = [...db.scheduleEvents].sort((a, b) => a.dayOrder - b.dayOrder || a.sortOrder - b.sortOrder);
  res.json(sorted);
});

app.post('/api/admin/events', requireAdminAuth, (req, res) => {
  const db = getDb();
  const { slug, title, time, dayLabel, dayDate, dayOrder, sortOrder, description, venue, address, mapsUrl, showOnRsvp, rsvpLabel } = req.body;
  if (!title || !dayDate) return res.status(400).json({ error: 'Title and day date are required' });

  const id = db.scheduleEvents.length ? Math.max(...db.scheduleEvents.map(e => e.id)) + 1 : 1;
  const generatedSlug = (slug || title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const event = {
    id,
    slug:        generatedSlug,
    title,
    time:        time        || '',
    dayLabel:    dayLabel    || '',
    dayDate,
    dayOrder:    parseInt(dayOrder,  10) || 1,
    sortOrder:   parseInt(sortOrder, 10) || 1,
    description: description || '',
    venue:       venue       || '',
    address:     address     || '',
    mapsUrl:     mapsUrl     || '',
    showOnRsvp:  showOnRsvp === true || showOnRsvp === 'true',
    rsvpLabel:   rsvpLabel   || ''
  };
  db.scheduleEvents.push(event);
  writeDb(db);
  res.json({ success: true, event });
});

app.put('/api/admin/events/:id', requireAdminAuth, (req, res) => {
  const db  = getDb();
  const idx = db.scheduleEvents.findIndex(e => e.id === parseInt(req.params.id, 10));
  if (idx === -1) return res.status(404).json({ error: 'Event not found' });

  const evt = db.scheduleEvents[idx];
  const fields = ['slug','title','time','dayLabel','dayDate','description','venue','address','mapsUrl','rsvpLabel'];
  fields.forEach(f => { if (req.body[f] !== undefined) evt[f] = req.body[f]; });

  if (req.body.dayOrder  !== undefined) evt.dayOrder  = parseInt(req.body.dayOrder,  10);
  if (req.body.sortOrder !== undefined) evt.sortOrder = parseInt(req.body.sortOrder, 10);
  if (req.body.showOnRsvp !== undefined) evt.showOnRsvp = req.body.showOnRsvp === true || req.body.showOnRsvp === 'true';

  writeDb(db);
  res.json({ success: true, event: evt });
});

app.delete('/api/admin/events/:id', requireAdminAuth, (req, res) => {
  const db  = getDb();
  const idx = db.scheduleEvents.findIndex(e => e.id === parseInt(req.params.id, 10));
  if (idx === -1) return res.status(404).json({ error: 'Event not found' });
  db.scheduleEvents.splice(idx, 1);
  writeDb(db);
  res.json({ success: true });
});

app.put('/api/admin/days/:dayOrder', requireAdminAuth, (req, res) => {
  const db       = getDb();
  const dayOrder = parseInt(req.params.dayOrder, 10);
  const { dayLabel, dayDate } = req.body;
  if (!dayDate) return res.status(400).json({ error: 'Day Date is required' });
  const affected = db.scheduleEvents.filter(e => e.dayOrder === dayOrder);
  if (!affected.length) return res.status(404).json({ error: 'No events found for that day' });
  affected.forEach(e => { e.dayLabel = dayLabel || ''; e.dayDate = dayDate; });
  writeDb(db);
  res.json({ success: true, updated: affected.length });
});

// ---------------------------------------------------------------------------
// API — Admin: RSVPs
// ---------------------------------------------------------------------------
app.get('/api/admin/rsvp-status', requireAdminAuth, (req, res) => {
  const db = getDb();
  res.json({ isOpen: db.settings.rsvp_open === true });
});

app.post('/api/admin/rsvp/toggle', requireAdminAuth, (req, res) => {
  const db = getDb();
  db.settings.rsvp_open = !db.settings.rsvp_open;
  writeDb(db);
  res.json({ isOpen: db.settings.rsvp_open });
});

app.get('/api/admin/stats', requireAdminAuth, (req, res) => {
  const db              = getDb();
  const guests          = db.guestList || [];
  const submittedParties = (db.parties || []).filter(p => p.submittedAt);

  // Guest-list party RSVP counts
  const partyAttending    = submittedParties.filter(p =>
    guests.filter(g => g.partyId === p.id).some(g => g.rsvpStatus === 'attending' || g.plusOneStatus === 'attending')
  ).length;
  const partyNotAttending = submittedParties.filter(p =>
    guests.filter(g => g.partyId === p.id).every(g =>
      g.rsvpStatus !== 'attending' && (!g.plusOneAllowed || g.plusOneStatus !== 'attending')
    )
  ).length;
  const partyGuests = guests.reduce((sum, g) => {
    if (g.rsvpStatus === 'attending') sum++;
    if (g.plusOneAllowed && g.plusOneStatus === 'attending') sum++;
    return sum;
  }, 0);

  const total        = submittedParties.length;
  const attending    = partyAttending;
  const notAttending = partyNotAttending;
  const totalGuests  = partyGuests;

  const rsvpEvents = (db.scheduleEvents || [])
    .filter(e => e.showOnRsvp)
    .sort((a, b) => a.dayOrder - b.dayOrder || a.sortOrder - b.sortOrder);

  const eventCounts = {};
  const eventLabels = {};
  rsvpEvents.forEach(evt => {
    let partyPersonCount = 0;
    submittedParties
      .filter(p => Array.isArray(p.events) && p.events.includes(evt.slug))
      .forEach(p => {
        guests.filter(g => g.partyId === p.id).forEach(g => {
          if (g.rsvpStatus === 'attending') partyPersonCount++;
          if (g.plusOneAllowed && g.plusOneStatus === 'attending') partyPersonCount++;
        });
      });

    eventCounts[evt.slug] = partyPersonCount;
    eventLabels[evt.slug] = evt.rsvpLabel || evt.title;
  });

  res.json({ total, attending, notAttending, totalGuests, eventCounts, eventLabels });
});

// ---------------------------------------------------------------------------
// API — Admin: Email blast
// ---------------------------------------------------------------------------
app.get('/api/admin/email/recipients', requireAdminAuth, (req, res) => {
  const db = getDb();
  const guests = db.guestList || [];
  const parties = (db.parties || []).filter(p => p.submittedAt && p.email);
  const result = parties.map(party => {
    const partyGuests = guests.filter(g => g.partyId === party.id);
    const hasAttending = partyGuests.some(g => g.rsvpStatus === 'attending' || g.plusOneStatus === 'attending');
    return { name: party.name, email: party.email, hasAttending, submittedAt: party.submittedAt };
  });
  res.json(result);
});

app.post('/api/admin/email/blast', requireAdminAuth, async (req, res) => {
  const db = getDb();
  const parties = (db.parties || []).filter(p => p.submittedAt && p.email);
  const guests  = db.guestList || [];
  const schedEvents = db.scheduleEvents || [];
  const siteUrl = process.env.SITE_URL || 'https://www.majaandjack.ca';
  const reminderTmpl = (db.emailTemplates || {}).reminder || {};

  const results = await Promise.allSettled(parties.map(async party => {
    const partyGuests = guests.filter(g => g.partyId === party.id);
    const hasAttending = partyGuests.some(g => g.rsvpStatus === 'attending' || g.plusOneStatus === 'attending');
    if (!hasAttending) return { skipped: true, party: party.name };

    const eventLabels = (party.events || []).map(slug => {
      const ev = schedEvents.find(e => e.slug === slug);
      return ev ? (ev.rsvpLabel || ev.title) : slug;
    });
    const members = partyGuests.map(g => ({
      name: g.name, status: g.rsvpStatus,
      plusOneAllowed: g.plusOneAllowed, plusOneName: g.plusOneName, plusOneStatus: g.plusOneStatus
    }));

    await resend.emails.send({
      from: 'Jack & Maja <noreply@majaandjack.ca>',
      to: emailList(party.email),
      subject: reminderTmpl.subject || "We can't wait to see you there! — Jack & Maja's Wedding",
      html: buildRsvpEmailHtml({ partyName: party.name, members, events: eventLabels, dietary: party.dietary, siteUrl, isReminder: true, customMessage: reminderTmpl.message || '', emailDetails: db.emailDetails || {} })
    });
    return { sent: true, party: party.name, email: party.email };
  }));

  const sent    = results.filter(r => r.status === 'fulfilled' && r.value?.sent).length;
  const skipped = results.filter(r => r.status === 'fulfilled' && r.value?.skipped).length;
  const failed  = results.filter(r => r.status === 'rejected').length;
  res.json({ sent, skipped, failed });
});

app.get('/api/admin/email/templates', requireAdminAuth, (req, res) => {
  const db = getDb();
  res.json(db.emailTemplates || {});
});

app.post('/api/admin/email/templates', requireAdminAuth, (req, res) => {
  const { attending, declined, reminder } = req.body;
  const db = getDb();
  if (!db.emailTemplates) db.emailTemplates = {};
  const clean = t => t ? { subject: (t.subject || '').trim(), message: (t.message || '').trim() } : null;
  if (attending) db.emailTemplates.attending = clean(attending);
  if (declined)  db.emailTemplates.declined  = clean(declined);
  if (reminder)  db.emailTemplates.reminder  = clean(reminder);
  writeDb(db);
  res.json({ success: true });
});

app.get('/api/admin/email/details', requireAdminAuth, (req, res) => {
  const db = getDb();
  res.json(db.emailDetails || {});
});

app.post('/api/admin/email/details', requireAdminAuth, (req, res) => {
  const db = getDb();
  if (!db.emailDetails) db.emailDetails = {};
  const fields = [
    'ceremonyDate', 'ceremonyTime', 'ceremonyVenue', 'ceremonyAddress',
    'cocktailTime', 'receptionDinnerTime', 'receptionEndTime', 'receptionVenue', 'receptionAddress',
    'dressCode'
  ];
  fields.forEach(f => { if (req.body[f] !== undefined) db.emailDetails[f] = String(req.body[f]).trim(); });
  writeDb(db);
  res.json({ success: true, emailDetails: db.emailDetails });
});

// ---------------------------------------------------------------------------
// API — Admin: Emails to parties that have NOT RSVPed yet
// ---------------------------------------------------------------------------
// Two kinds, both only ever sent to parties with no RSVP submitted and an email on file:
//   rsvpReminder — "please RSVP" nudge
//   noResponse   — "we're taking this as a no; if that's a mistake, update your RSVP"
// The send loop re-reads db.json before every email so an RSVP that arrives mid-send is
// skipped and never overwritten (only a per-party "last sent" timestamp is written back).
const PENDING_EMAIL_DEFAULTS = {
  rsvpReminder: {
    subject:  "A friendly reminder to RSVP — Jack & Maja's Wedding",
    headline: "We'd love to hear from you!",
    message:  "We haven't received your RSVP yet and would love to know if you can join us in Canmore. Please take a moment to RSVP on our wedding website — it only takes a minute.",
    button:   'RSVP on Our Website'
  },
  noResponse: {
    subject:  "We'll miss you — Jack & Maja's Wedding",
    headline: 'Thank you for letting us know.',
    message:  "Thank you for RSVPing no — we're sorry you can't make it and we'll miss you on the day. If this is a mistake, please go on our wedding website and update your RSVP information.",
    button:   'Update My RSVP'
  }
};
const PENDING_EMAIL_TYPES = Object.keys(PENDING_EMAIL_DEFAULTS);
const PENDING_SENT_FIELD  = { rsvpReminder: 'rsvpReminderSentAt', noResponse: 'noResponseSentAt' };
const PENDING_EXCLUDE_FIELD = { rsvpReminder: 'excludeRsvpReminder', noResponse: 'excludeNoResponse' };

function isValidEmail(s) {
  return /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(String(s || '').trim());
}

// A party's email field can hold several addresses ("a@x.com, b@y.com") so everyone in the
// group gets the email. These split / check / tidy that list.
function emailList(s) {
  return String(s || '').split(/[\s,;]+/).map(e => e.trim()).filter(Boolean);
}
function isValidEmailList(s) {
  const list = emailList(s);
  return list.length > 0 && list.every(isValidEmail);
}
function tidyEmailList(s) {
  return [...new Set(emailList(s).map(e => e))].join(', ');
}

function getPendingTemplate(db, type) {
  const saved = (db.emailTemplates || {})[type] || {};
  const def   = PENDING_EMAIL_DEFAULTS[type];
  return {
    subject:  saved.subject  || def.subject,
    headline: saved.headline || def.headline,
    message:  saved.message  || def.message,
    button:   def.button
  };
}

// The website password shown in the non-responder emails. The real one is stored only as a
// bcrypt hash, so the admin types it once on the Emails page; it is checked against the hash
// when saved and again before every send, so a typo or a later password change can't go out.
function emailSitePassword(db) {
  const pw = (db.settings || {}).emailSitePassword || '';
  return { pw, ok: !pw || bcrypt.compareSync(pw, db.settings.site_password) };
}

function pendingParties(db) {
  const guests = db.guestList || [];
  return (db.parties || [])
    .filter(p => !p.submittedAt)
    .map(p => ({ party: p, members: guests.filter(g => g.partyId === p.id) }))
    .sort((a, b) => a.party.name.localeCompare(b.party.name));
}

function buildPendingEmailHtml({ partyName, memberNames, tmpl, siteUrl, sitePassword = '' }) {
  const nameItems = memberNames.map(n => `<li style="margin-bottom:4px;">${escEmail(n)}</li>`).join('');
  const rsvpUrl = siteUrl.replace(/\/+$/, '') + '/rsvp';
  const paragraphs = String(tmpl.message || '').split(/\n{2,}/).map(p =>
    `<p style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#374151;line-height:1.65;margin:0 0 16px;">${escEmail(p).replace(/\n/g, '<br>')}</p>`
  ).join('');
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escEmail(tmpl.subject)}</title></head>
<body style="margin:0;padding:0;background:#F5E6D3;font-family:Arial,Helvetica,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F5E6D3;">
  <tr><td align="center" style="padding:40px 16px;">
    <table width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;">
      <tr>
        <td style="background:#3D6B4D;text-align:center;padding:36px 40px 24px;">
          <div style="font-family:Georgia,serif;font-style:italic;font-size:38px;color:#F5E6D3;line-height:1.1;">J &amp; M</div>
          <div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#A9BEDD;text-transform:uppercase;letter-spacing:0.15em;margin-top:8px;">Jack &amp; Maja's Wedding</div>
        </td>
      </tr>
      <tr><td style="background:#5C1B3B;height:4px;font-size:1px;line-height:1px;">&nbsp;</td></tr>
      <tr>
        <td style="background:#ffffff;padding:40px;">
          <h1 style="font-family:Georgia,serif;font-size:24px;color:#3D6B4D;margin:0 0 16px;font-weight:normal;">${escEmail(tmpl.headline)}</h1>
          <p style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#6b7280;margin:0 0 16px;">Dear ${escEmail(partyName)},</p>
          ${paragraphs}
          ${nameItems ? `
          <table width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-top:2px solid #A9BEDD;font-size:1px;line-height:1px;">&nbsp;</td></tr></table>
          <p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#5C1B3B;text-transform:uppercase;letter-spacing:0.12em;font-weight:bold;margin:24px 0 10px;">Your Invitation Includes</p>
          <ul style="margin:0 0 8px;padding:0 0 0 20px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#1f2937;">${nameItems}</ul>` : ''}
          ${sitePassword ? `
          <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;"><tr><td align="center" style="background:#F5E6D3;border-radius:6px;padding:16px 20px;">
            <p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#5C1B3B;text-transform:uppercase;letter-spacing:0.12em;font-weight:bold;margin:0 0 6px;">Website Password</p>
            <p style="font-family:Georgia,serif;font-size:20px;color:#3D6B4D;margin:0 0 6px;letter-spacing:0.04em;">${escEmail(sitePassword)}</p>
            <p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#6b7280;margin:0;">You'll be asked for this when you open the website.</p>
          </td></tr></table>` : ''}
          <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:28px;"><tr><td align="center">
            <a href="${escEmail(rsvpUrl)}" style="display:inline-block;background:#5C1B3B;color:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:bold;text-decoration:none;padding:14px 32px;border-radius:6px;letter-spacing:0.04em;">${escEmail(tmpl.button)}</a>
          </td></tr></table>
        </td>
      </tr>
      <tr>
        <td style="padding:28px 40px 40px;text-align:center;">
          <p style="font-family:Georgia,serif;font-style:italic;font-size:16px;color:#3D6B4D;margin:0 0 8px;">With love, Jack &amp; Maja</p>
          <p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#9ca3af;margin:0;">August 29, 2027 &middot; Canmore, Alberta</p>
        </td>
      </tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}

function memberNamesFor(members) {
  const names = [];
  members.forEach(m => {
    names.push(m.name);
    if (m.plusOneAllowed) names.push(m.plusOneName ? m.plusOneName : `Plus one for ${m.name}`);
  });
  return names;
}

app.get('/api/admin/email/pending', requireAdminAuth, (_req, res) => {
  const db = getDb();
  const parties = pendingParties(db).map(({ party, members }) => ({
    id:     party.id,
    name:   party.name,
    email:  party.email || '',
    hasValidEmail: isValidEmailList(party.email),
    guests: members.length + members.filter(m => m.plusOneAllowed).length,
    rsvpReminderSentAt: party.rsvpReminderSentAt || null,
    noResponseSentAt:   party.noResponseSentAt   || null,
    excludeRsvpReminder: party.excludeRsvpReminder === true,
    excludeNoResponse:   party.excludeNoResponse   === true
  }));
  const templates = {};
  PENDING_EMAIL_TYPES.forEach(t => { templates[t] = getPendingTemplate(db, t); });
  const sp = emailSitePassword(db);
  res.json({ parties, templates, rsvpOpen: db.settings.rsvp_open === true, sitePassword: sp.pw, sitePasswordOk: sp.ok });
});

app.post('/api/admin/email/site-password', requireAdminAuth, (req, res) => {
  const pw = String((req.body || {}).password || '').trim();
  const db = getDb();
  if (pw && !bcrypt.compareSync(pw, db.settings.site_password)) {
    return res.status(400).json({ error: "That isn't the current website password, so it wasn't saved. Check for typos." });
  }
  db.settings.emailSitePassword = pw;
  writeDb(db);
  res.json({ success: true, sitePassword: pw });
});

// Exclude / include a party from one of the two pending emails (only touches that one flag)
app.post('/api/admin/email/pending/exclude', requireAdminAuth, (req, res) => {
  const { partyId, type, excluded } = req.body || {};
  if (!PENDING_EMAIL_TYPES.includes(type)) return res.status(400).json({ error: 'Unknown email type' });
  const db    = getDb();
  const party = (db.parties || []).find(p => p.id === partyId);
  if (!party) return res.status(404).json({ error: 'Party not found' });
  party[PENDING_EXCLUDE_FIELD[type]] = excluded === true;
  writeDb(db);
  res.json({ success: true, excluded: party[PENDING_EXCLUDE_FIELD[type]] });
});

app.post('/api/admin/email/pending/templates', requireAdminAuth, (req, res) => {
  const { type, subject, headline, message } = req.body || {};
  if (!PENDING_EMAIL_TYPES.includes(type)) return res.status(400).json({ error: 'Unknown email type' });
  const db = getDb();
  if (!db.emailTemplates) db.emailTemplates = {};
  db.emailTemplates[type] = {
    subject:  String(subject  || '').trim(),
    headline: String(headline || '').trim(),
    message:  String(message  || '').trim()
  };
  writeDb(db);
  res.json({ success: true, template: getPendingTemplate(db, type) });
});

app.post('/api/admin/email/pending/preview', requireAdminAuth, (req, res) => {
  const { type, subject, headline, message } = req.body || {};
  if (!PENDING_EMAIL_TYPES.includes(type)) return res.status(400).json({ error: 'Unknown email type' });
  const def  = PENDING_EMAIL_DEFAULTS[type];
  const tmpl = {
    subject:  String(subject  || '').trim() || def.subject,
    headline: String(headline || '').trim() || def.headline,
    message:  String(message  || '').trim() || def.message,
    button:   def.button
  };
  const siteUrl = process.env.SITE_URL || 'https://www.majaandjack.ca';
  const sitePassword = emailSitePassword(getDb()).pw;
  res.json({ html: buildPendingEmailHtml({ partyName: 'The Smith Family', memberNames: ['Jane Smith', 'John Smith'], tmpl, siteUrl, sitePassword }) });
});

// Test sends always go to the couple's own inbox, never to a guest
const TEST_EMAIL_TO = 'majaandjack@gmail.com';

app.post('/api/admin/email/pending/test', requireAdminAuth, async (req, res) => {
  const { type } = req.body || {};
  const to = TEST_EMAIL_TO;
  if (!PENDING_EMAIL_TYPES.includes(type)) return res.status(400).json({ error: 'Unknown email type' });
  const db   = getDb();
  const tmpl = getPendingTemplate(db, type);
  const siteUrl = process.env.SITE_URL || 'https://www.majaandjack.ca';
  try {
    const result = await resend.emails.send({
      from: 'Jack & Maja <noreply@majaandjack.ca>',
      to:   String(to).trim(),
      subject: '[TEST] ' + tmpl.subject,
      html: buildPendingEmailHtml({ partyName: 'The Smith Family', memberNames: ['Jane Smith', 'John Smith'], tmpl, siteUrl, sitePassword: emailSitePassword(db).pw })
    });
    if (result && result.error) throw new Error(result.error.message || 'Send failed');
    res.json({ success: true, to });
  } catch (err) {
    res.status(500).json({ error: 'Test email failed: ' + err.message });
  }
});

// Test of the existing emails (attending / declined confirmation, reminder blast) using the
// saved wording and a made-up sample party
app.post('/api/admin/email/test', requireAdminAuth, async (req, res) => {
  const { type } = req.body || {};
  if (!['attending', 'declined', 'reminder'].includes(type)) return res.status(400).json({ error: 'Unknown email type' });
  const db = getDb();
  const tmpl = (db.emailTemplates || {})[type] || {};
  const siteUrl = process.env.SITE_URL || 'https://www.majaandjack.ca';
  const going = type !== 'declined';
  const members = [
    { name: 'Jane Smith', status: going ? 'attending' : 'declined' },
    { name: 'John Smith', status: going ? 'attending' : 'declined' }
  ];
  const fallback = { attending: "RSVP Confirmation — Jack & Maja's Wedding", declined: "RSVP Confirmation — Jack & Maja's Wedding", reminder: "We can't wait to see you there! — Jack & Maja's Wedding" }[type];
  try {
    const result = await resend.emails.send({
      from: 'Jack & Maja <noreply@majaandjack.ca>',
      to:   TEST_EMAIL_TO,
      subject: '[TEST] ' + (tmpl.subject || fallback),
      html: buildRsvpEmailHtml({
        partyName: 'The Smith Family', members,
        events: going ? ['Ceremony & Reception'] : [], dietary: going ? 'Jane: vegetarian (sample)' : '',
        siteUrl, isReminder: type === 'reminder', customMessage: tmpl.message || '', emailDetails: db.emailDetails || {}
      })
    });
    if (result && result.error) throw new Error(result.error.message || 'Send failed');
    res.json({ success: true, to: TEST_EMAIL_TO });
  } catch (err) {
    res.status(500).json({ error: 'Test email failed: ' + err.message });
  }
});

app.post('/api/admin/email/pending/send', requireAdminAuth, async (req, res) => {
  const { type } = req.body || {};
  if (!PENDING_EMAIL_TYPES.includes(type)) return res.status(400).json({ error: 'Unknown email type' });
  const siteUrl = process.env.SITE_URL || 'https://www.majaandjack.ca';
  const sentField = PENDING_SENT_FIELD[type];
  const exclField = PENDING_EXCLUDE_FIELD[type];
  const sp = emailSitePassword(getDb());
  if (!sp.ok) return res.status(400).json({ error: 'The website password saved for these emails no longer matches the real one. Update it on the Emails page before sending.' });

  // Snapshot of who to email right now; each one is re-checked just before sending
  const targets = pendingParties(getDb())
    .filter(({ party }) => isValidEmailList(party.email) && party[exclField] !== true)
    .map(({ party }) => party.id);

  let sent = 0, failed = 0, skipped = 0;
  const failures = [];
  for (const partyId of targets) {
    const db    = getDb();                                   // fresh read every time
    const party = (db.parties || []).find(p => p.id === partyId);
    if (!party || party.submittedAt || !isValidEmailList(party.email) || party[exclField] === true) { skipped++; continue; }
    const members = (db.guestList || []).filter(g => g.partyId === partyId);
    const tmpl    = getPendingTemplate(db, type);
    try {
      const result = await resend.emails.send({
        from:    'Jack & Maja <noreply@majaandjack.ca>',
        to:      emailList(party.email),
        subject: tmpl.subject,
        html:    buildPendingEmailHtml({ partyName: party.name, memberNames: memberNamesFor(members), tmpl, siteUrl, sitePassword: emailSitePassword(db).pw })
      });
      if (result && result.error) throw new Error(result.error.message || 'Send failed');
      sent++;
      // Re-read again before writing so nothing that changed during the send is lost
      const db2 = getDb();
      const p2  = (db2.parties || []).find(p => p.id === partyId);
      if (p2) { p2[sentField] = new Date().toISOString(); writeDb(db2); }
    } catch (err) {
      failed++;
      failures.push({ party: party.name, error: err.message });
      console.error(`Pending email (${type}) failed for ${party.name}:`, err.message);
    }
    await new Promise(r => setTimeout(r, 600));             // stay under Resend's rate limit
  }
  res.json({ sent, skipped, failed, failures });
});

// ---------------------------------------------------------------------------
// API — Admin: Photo management
// ---------------------------------------------------------------------------

// Replace a site background photo
app.post('/api/admin/photos/site/:slot', requireAdminAuth, upload.single('photo'), (req, res) => {
  const slot       = req.params.slot;
  const targetFile = SITE_PHOTO_SLOTS[slot];

  if (!targetFile) {
    if (req.file) fs.unlinkSync(path.join(imagesDir, req.file.filename));
    return res.status(400).json({ error: 'Invalid photo slot' });
  }
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

  const tmpPath    = path.join(imagesDir, req.file.filename);
  const targetPath = path.join(imagesDir, targetFile);
  fs.renameSync(tmpPath, targetPath);
  res.json({ success: true, filename: targetFile });
});

// Get gallery list (admin)
app.get('/api/admin/gallery', requireAdminAuth, (req, res) => {
  const db = getDb();
  res.json(db.gallery);
});

// Add a gallery photo
app.post('/api/admin/gallery', requireAdminAuth, upload.single('photo'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

  const db  = getDb();
  const id  = db.gallery.length ? Math.max(...db.gallery.map(g => g.id)) + 1 : 1;
  const ext = path.extname(req.file.filename);
  const filename = `gallery-${id}${ext}`;

  fs.renameSync(
    path.join(imagesDir, req.file.filename),
    path.join(imagesDir, filename)
  );

  const alt = (req.body.alt || '').trim() || 'Jack and Maja';
  db.gallery.push({ id, filename, alt });
  writeDb(db);

  res.json({ success: true, photo: db.gallery[db.gallery.length - 1] });
});

// Remove a gallery photo
app.delete('/api/admin/gallery/:id', requireAdminAuth, (req, res) => {
  const db  = getDb();
  const idx = db.gallery.findIndex(g => g.id === parseInt(req.params.id, 10));
  if (idx === -1) return res.status(404).json({ error: 'Photo not found' });

  const photo    = db.gallery[idx];
  const filePath = path.join(imagesDir, photo.filename);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

  db.gallery.splice(idx, 1);
  writeDb(db);
  res.json({ success: true });
});

// Get wedding party (admin)
app.get('/api/admin/party', requireAdminAuth, (req, res) => {
  const db = getDb();
  res.json(db.weddingParty);
});

// Add a wedding party member
app.post('/api/admin/party', requireAdminAuth, (req, res) => {
  const { side, role } = req.body;
  if (!side || !['bridal', 'groomsmen'].includes(side)) return res.status(400).json({ error: 'side must be bridal or groomsmen' });
  if (!role || !role.trim()) return res.status(400).json({ error: 'role is required' });
  const db     = getDb();
  const slot   = `custom-${Date.now()}`;
  const member = { slot, role: role.trim(), name: '', description: '', photo: null };
  db.weddingParty[side].push(member);
  writeDb(db);
  res.json({ success: true, member });
});

// Delete a wedding party member
app.delete('/api/admin/party/:slot', requireAdminAuth, (req, res) => {
  const { slot } = req.params;
  const db = getDb();
  let removed = null;
  ['bridal', 'groomsmen'].forEach(side => {
    const idx = db.weddingParty[side].findIndex(m => m.slot === slot);
    if (idx !== -1) { [removed] = db.weddingParty[side].splice(idx, 1); }
  });
  if (!removed) return res.status(404).json({ error: 'Member not found' });
  if (removed.photo) {
    const photoPath = path.join(imagesDir, removed.photo);
    if (fs.existsSync(photoPath)) try { fs.unlinkSync(photoPath); } catch {}
  }
  writeDb(db);
  res.json({ success: true });
});

// Update a wedding party member (name, description, and/or photo)
app.post('/api/admin/party/:slot', requireAdminAuth, upload.single('photo'), (req, res) => {
  const { slot } = req.params;
  const db       = getDb();

  const member =
    db.weddingParty.bridal.find(m => m.slot === slot) ||
    db.weddingParty.groomsmen.find(m => m.slot === slot);

  if (!member) {
    if (req.file) fs.unlinkSync(path.join(imagesDir, req.file.filename));
    return res.status(404).json({ error: 'Party member slot not found' });
  }

  if (req.body.name        !== undefined) member.name        = req.body.name.trim();
  if (req.body.description !== undefined) member.description = req.body.description.trim();

  if (req.file) {
    const ext      = path.extname(req.file.filename);
    const filename = `party-${slot}${ext}`;

    fs.renameSync(
      path.join(imagesDir, req.file.filename),
      path.join(imagesDir, filename)
    );

    // Remove old photo file if it had a different extension
    if (member.photo && member.photo !== filename) {
      const oldPath = path.join(imagesDir, member.photo);
      if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
    }
    member.photo = filename;
  }

  writeDb(db);
  res.json({ success: true, member });
});

// ---------------------------------------------------------------------------
// Admin page — Music
// ---------------------------------------------------------------------------
app.get('/admin/music', requireAdminAuth, (_req, res) => res.sendFile(path.join(__dirname, 'admin', 'music.html')));

// ---------------------------------------------------------------------------
// Music API
// ---------------------------------------------------------------------------

// Public: returns enabled state + src (used by guest pages to show the player)
app.get('/api/music', (_req, res) => {
  const db = getDb();
  const m  = db.music || {};
  if (!m.enabled) return res.json({ enabled: false });
  if (m.source === 'spotify' && m.previewUrl) {
    return res.json({ enabled: true, src: m.previewUrl, displayName: m.displayName || m.trackName || '', albumArt: m.albumArt || '', trackName: m.trackName || '', artist: m.artist || '' });
  }
  if (m.source === 'upload' && m.filename) {
    return res.json({ enabled: true, src: `/audio/${m.filename}`, displayName: m.displayName || '' });
  }
  res.json({ enabled: false });
});

// Admin: full settings
app.get('/api/admin/music', requireAdminAuth, (_req, res) => {
  const db = getDb();
  res.json(db.music || { enabled: false, filename: null, displayName: '' });
});

// Admin: upload audio file
app.post('/api/admin/music/upload', requireAdminAuth, musicUpload.single('audio'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No audio file provided' });
  const db = getDb();
  if (!db.music) db.music = { enabled: false, source: null, filename: null, previewUrl: null, trackName: '', artist: '', albumArt: '', displayName: '' };

  // Delete old file if it had a different name
  if (db.music.filename && db.music.filename !== req.file.filename) {
    const oldPath = path.join(audioDir, db.music.filename);
    if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
  }

  db.music.source   = 'upload';
  db.music.filename = req.file.filename;
  if (req.body.displayName !== undefined) db.music.displayName = req.body.displayName.trim();
  writeDb(db);
  res.json({ success: true, filename: req.file.filename });
});

// Admin: save a Spotify preview selection
app.post('/api/admin/music/spotify', requireAdminAuth, (req, res) => {
  const { previewUrl, trackName, artist, albumArt } = req.body;
  if (!previewUrl) return res.status(400).json({ error: 'previewUrl is required' });
  const db = getDb();
  if (!db.music) db.music = { enabled: false, source: null, filename: null, previewUrl: null, trackName: '', artist: '', albumArt: '', displayName: '' };
  db.music.source     = 'spotify';
  db.music.previewUrl = previewUrl;
  db.music.trackName  = trackName  || '';
  db.music.artist     = artist     || '';
  db.music.albumArt   = albumArt   || '';
  writeDb(db);
  res.json({ success: true });
});

// Admin: update settings (enabled toggle, displayName)
app.post('/api/admin/music/settings', requireAdminAuth, (req, res) => {
  const db = getDb();
  if (!db.music) db.music = { enabled: false, filename: null, displayName: '' };
  if (req.body.enabled     !== undefined) db.music.enabled     = req.body.enabled === true || req.body.enabled === 'true';
  if (req.body.displayName !== undefined) db.music.displayName = req.body.displayName.trim();
  writeDb(db);
  res.json({ success: true, music: db.music });
});

// Admin: delete song
app.delete('/api/admin/music', requireAdminAuth, (_req, res) => {
  const db = getDb();
  if (db.music && db.music.filename) {
    const filePath = path.join(audioDir, db.music.filename);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
  db.music = { enabled: false, filename: null, displayName: '' };
  writeDb(db);
  res.json({ success: true });
});

// ---------------------------------------------------------------------------
// API — in-place content overrides (admin inline text editing)
// ---------------------------------------------------------------------------
app.get('/api/content', (req, res) => {
  const db = getDb();
  res.json({
    content: db.content || {},
    isAdmin: !!(req.session && req.session.adminAuthenticated)
  });
});

app.put('/api/admin/content', requireAdminAuth, (req, res) => {
  const { key, value } = req.body;
  if (!key || typeof key !== 'string') return res.status(400).json({ error: 'key is required' });
  const db = getDb();
  if (!db.content) db.content = {};
  if (value === null) {
    delete db.content[key];
  } else {
    db.content[key] = String(value);
  }
  writeDb(db);
  res.json({ success: true, content: db.content });
});

// ---------------------------------------------------------------------------
// API — detail sections & cards
// ---------------------------------------------------------------------------
app.get('/api/details', (_req, res) => {
  const db = getDb();
  res.json({
    sections: (db.detailSections || []).slice().sort((a, b) => a.sortOrder - b.sortOrder),
    cards:    (db.detailCards    || []).slice().sort((a, b) => a.sortOrder - b.sortOrder)
  });
});

app.get('/api/admin/details', requireAdminAuth, (_req, res) => {
  const db = getDb();
  res.json({
    sections: (db.detailSections || []).slice().sort((a, b) => a.sortOrder - b.sortOrder),
    cards:    (db.detailCards    || []).slice().sort((a, b) => a.sortOrder - b.sortOrder)
  });
});

app.put('/api/admin/details/sections/:id', requireAdminAuth, (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const sec = (db.detailSections || []).find(s => s.id === id);
  if (!sec) return res.status(404).json({ error: 'Section not found' });
  const { label, title, subtitle } = req.body;
  if (label    !== undefined) sec.label    = label.trim();
  if (title    !== undefined) sec.title    = title.trim();
  if (subtitle !== undefined) sec.subtitle = subtitle.trim();
  writeDb(db);
  res.json({ success: true, section: sec });
});

app.post('/api/admin/details/cards', requireAdminAuth, (req, res) => {
  const { sectionId, badge, title, body, note, showDresscodePhoto, sortOrder } = req.body;
  if (!sectionId) return res.status(400).json({ error: 'sectionId is required' });
  const db = getDb();
  if (!db.detailCards) db.detailCards = [];
  const maxId    = db.detailCards.reduce((m, c) => Math.max(m, c.id    || 0), 0);
  const maxOrder = db.detailCards.filter(c => c.sectionId === Number(sectionId)).reduce((m, c) => Math.max(m, c.sortOrder || 0), 0);
  const card = {
    id:                maxId + 1,
    sectionId:         Number(sectionId),
    sortOrder:         sortOrder != null ? Number(sortOrder) : maxOrder + 1,
    badge:             (badge  || '').trim(),
    title:             (title  || '').trim(),
    body:              (body   || '').trim(),
    note:              (note   || '').trim(),
    showDresscodePhoto: showDresscodePhoto === true || showDresscodePhoto === 'true'
  };
  db.detailCards.push(card);
  writeDb(db);
  res.json({ success: true, card });
});

app.put('/api/admin/details/cards/:id', requireAdminAuth, (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const card = (db.detailCards || []).find(c => c.id === id);
  if (!card) return res.status(404).json({ error: 'Card not found' });
  const { badge, title, body, note, showDresscodePhoto, sortOrder, sectionId } = req.body;
  if (badge              !== undefined) card.badge              = badge.trim();
  if (title              !== undefined) card.title              = title.trim();
  if (body               !== undefined) card.body               = body.trim();
  if (note               !== undefined) card.note               = note.trim();
  if (showDresscodePhoto !== undefined) card.showDresscodePhoto = showDresscodePhoto === true || showDresscodePhoto === 'true';
  if (sortOrder          !== undefined) card.sortOrder          = Number(sortOrder);
  if (sectionId          !== undefined) card.sectionId          = Number(sectionId);
  writeDb(db);
  res.json({ success: true, card });
});

app.delete('/api/admin/details/cards/:id', requireAdminAuth, (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const idx = (db.detailCards || []).findIndex(c => c.id === id);
  if (idx === -1) return res.status(404).json({ error: 'Card not found' });
  db.detailCards.splice(idx, 1);
  writeDb(db);
  res.json({ success: true });
});

// ---------------------------------------------------------------------------
// API — accommodations
// ---------------------------------------------------------------------------
app.get('/api/accommodations', (_req, res) => {
  const db = getDb();
  const list = (db.accommodations || []).slice().sort((a, b) => a.sortOrder - b.sortOrder);
  res.json(list);
});

app.get('/api/admin/accommodations', requireAdminAuth, (_req, res) => {
  const db = getDb();
  const list = (db.accommodations || []).slice().sort((a, b) => a.sortOrder - b.sortOrder);
  res.json(list);
});

app.post('/api/admin/accommodations', requireAdminAuth, (req, res) => {
  const { name, badge, description, discountCode, link, directionsUrl, sortOrder } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Name is required' });
  const db = getDb();
  if (!db.accommodations) db.accommodations = [];
  const maxId = db.accommodations.reduce((m, a) => Math.max(m, a.id || 0), 0);
  const maxOrder = db.accommodations.reduce((m, a) => Math.max(m, a.sortOrder || 0), 0);
  const item = {
    id:           maxId + 1,
    sortOrder:    sortOrder != null ? Number(sortOrder) : maxOrder + 1,
    name:         name.trim(),
    badge:        (badge         || '').trim(),
    description:  (description   || '').trim(),
    discountCode: (discountCode  || '').trim(),
    link:         (link          || '').trim(),
    directionsUrl:(directionsUrl || '').trim()
  };
  db.accommodations.push(item);
  writeDb(db);
  res.json({ success: true, accommodation: item });
});

app.put('/api/admin/accommodations/:id', requireAdminAuth, (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const idx = (db.accommodations || []).findIndex(a => a.id === id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  const { name, badge, description, discountCode, link, directionsUrl, sortOrder } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Name is required' });
  const item = db.accommodations[idx];
  item.name          = name.trim();
  item.badge         = (badge         || '').trim();
  item.description   = (description   || '').trim();
  item.discountCode  = (discountCode  || '').trim();
  item.link          = (link          || '').trim();
  item.directionsUrl = (directionsUrl || '').trim();
  if (sortOrder != null) item.sortOrder = Number(sortOrder);
  writeDb(db);
  res.json({ success: true, accommodation: item });
});

app.delete('/api/admin/accommodations/:id', requireAdminAuth, (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const idx = (db.accommodations || []).findIndex(a => a.id === id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  db.accommodations.splice(idx, 1);
  writeDb(db);
  res.json({ success: true });
});

// ---------------------------------------------------------------------------
// API — Guest list RSVP (public)
// ---------------------------------------------------------------------------
app.get('/api/rsvp/search', requireSiteAuthApi, (req, res) => {
  const q = (req.query.q || '').trim();
  if (q.length < 2) return res.json([]);
  const db      = getDb();
  const guests  = db.guestList || [];
  const parties = db.parties   || [];

  const results = guests
    .map(g => ({ g, score: fuzzyScore(g.name, q) }))
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map(({ g }) => {
      const party = parties.find(p => p.id === g.partyId);
      return { id: g.id, name: g.name, partyId: g.partyId, partyName: party ? party.name : g.name };
    });

  res.json(results);
});

app.get('/api/rsvp/party/:partyId', requireSiteAuthApi, (req, res) => {
  const db    = getDb();
  const full  = (db.parties || []).find(p => p.id === req.params.partyId);
  if (!full) return res.status(404).json({ error: 'Party not found' });

  // Only what the RSVP form needs. Email and phone are never sent back (just whether we have
  // them), and admin-only fields (notes, email send dates, exclusions) stay on the server.
  const party = {
    id: full.id, name: full.name, submittedAt: full.submittedAt || null,
    events: full.events || [], dietary: full.dietary || '', message: full.message || '',
    songUri: full.songUri || '', songName: full.songName || '',
    hasEmail: !!(full.email && String(full.email).trim()),
    hasPhone: !!(full.phone && String(full.phone).trim())
  };
  const members = (db.guestList || []).filter(g => g.partyId === full.id).map(g => ({
    id: g.id, name: g.name, partyId: g.partyId, plusOneAllowed: !!g.plusOneAllowed,
    rsvpStatus: g.rsvpStatus, plusOneName: g.plusOneName || null, plusOneStatus: g.plusOneStatus || null
  }));
  const deadline   = db.settings.rsvp_guest_deadline;
  const pastDeadline = deadline && new Date(deadline) < new Date();

  res.json({
    party,
    members,
    alreadySubmitted: !!party.submittedAt,
    canUpdate:        party.submittedAt ? !pastDeadline : true,
    deadline
  });
});

app.post('/api/rsvp/party/:partyId', requireSiteAuthApi, (req, res) => {
  const db = getDb();
  if (!db.settings.rsvp_open) return res.status(403).json({ error: 'RSVP is currently closed.' });

  const party = (db.parties || []).find(p => p.id === req.params.partyId);
  if (!party) return res.status(404).json({ error: 'Party not found' });

  if (party.submittedAt) {
    const deadline = db.settings.rsvp_guest_deadline;
    if (deadline && new Date(deadline) < new Date()) {
      return res.status(403).json({ error: 'The RSVP deadline has passed.' });
    }
  }

  const { responses, plusOnes, submittedBy, events, dietary, message, songUri, songName, email, phone } = req.body;
  if (!Array.isArray(responses) || !responses.length) {
    return res.status(400).json({ error: 'responses array is required' });
  }

  responses.forEach(r => {
    const guest = (db.guestList || []).find(g => g.id === r.id && g.partyId === party.id);
    if (guest) {
      guest.rsvpStatus = r.attending ? 'attending' : 'declined';
      guest.updatedAt  = new Date().toISOString();
    }
  });

  if (Array.isArray(plusOnes)) {
    plusOnes.forEach(po => {
      const guest = (db.guestList || []).find(g => g.id === po.guestId && g.partyId === party.id);
      if (guest && guest.plusOneAllowed) {
        guest.plusOneName   = (po.name || '').trim() || null;
        guest.plusOneStatus = po.attending ? 'attending' : 'declined';
        guest.updatedAt     = new Date().toISOString();
      }
    });
  }

  party.submittedAt = new Date().toISOString();
  party.submittedBy = submittedBy || null;
  party.events      = Array.isArray(events) ? events : [];
  party.dietary     = (dietary  || '').trim();
  party.message     = (message  || '').trim();
  party.songUri     = (songUri  || '').trim();
  party.songName    = (songName || '').trim();
  // Keep an email the admin added for this party if the guest leaves the box blank
  party.email       = (email    || '').trim() || party.email || '';
  party.phone       = (phone    || '').trim() || party.phone || '';   // blank keeps the one on file
  writeDb(db);
  res.json({ success: true });

  // Fire-and-forget phone push notification
  try {
    const guests = (db.guestList || []).filter(g => g.partyId === party.id);
    const attendingCount = guests.filter(g => g.rsvpStatus === 'attending').length
      + guests.filter(g => g.plusOneAllowed && g.plusOneStatus === 'attending').length;
    const title = attendingCount > 0
      ? `RSVP: ${party.name} — ${attendingCount} attending`
      : `RSVP: ${party.name} — declined`;
    const notes = [];
    if (party.dietary)  notes.push('dietary notes');
    if (party.songName) notes.push(`song: ${party.songName}`);
    if (party.message)  notes.push('left a message');
    sendRsvpNotification(title, notes.length ? notes.join(', ') : 'Submitted via majaandjack.ca');
  } catch (e) {
    console.error('Notification build error:', e.message);
  }

  // Fire-and-forget confirmation email
  if (party.email) {
    try {
      const guests = (db.guestList || []).filter(g => g.partyId === party.id);
      const schedEvents = db.scheduleEvents || [];
      const eventLabels = (party.events || []).map(slug => {
        const ev = schedEvents.find(e => e.slug === slug);
        return ev ? (ev.rsvpLabel || ev.title) : slug;
      });
      const members = guests.map(g => ({
        name: g.name, status: g.rsvpStatus,
        plusOneAllowed: g.plusOneAllowed, plusOneName: g.plusOneName, plusOneStatus: g.plusOneStatus
      }));
      const siteUrl = process.env.SITE_URL || 'https://www.majaandjack.ca';
      const someAttending = members.some(m => m.status === 'attending' || (m.plusOneAllowed && m.plusOneStatus === 'attending'));
      const templates = db.emailTemplates || {};
      const tmpl = someAttending ? (templates.attending || {}) : (templates.declined || {});
      resend.emails.send({
        from: 'Jack & Maja <noreply@majaandjack.ca>',
        to: emailList(party.email),
        subject: tmpl.subject || "RSVP Confirmation — Jack & Maja's Wedding",
        html: buildRsvpEmailHtml({ partyName: party.name, members, events: eventLabels, dietary: party.dietary, siteUrl, isReminder: false, customMessage: tmpl.message || '', emailDetails: db.emailDetails || {} })
      }).catch(err => console.error('RSVP confirmation email failed:', err.message));
    } catch (e) {
      console.error('Email build error:', e.message);
    }
  }
});

// ---------------------------------------------------------------------------
// API — Guest list admin
// ---------------------------------------------------------------------------
app.get('/api/admin/guestlist', requireAdminAuth, (_req, res) => {
  const db      = getDb();
  const parties = (db.parties   || []).slice().sort((a, b) => a.name.localeCompare(b.name));
  const guests  = db.guestList  || [];
  const result  = parties.map(p => ({
    ...p,
    members: guests.filter(g => g.partyId === p.id).sort((a, b) => a.name.localeCompare(b.name))
  }));
  res.json({ parties: result });
});

app.get('/api/admin/guestlist/stats', requireAdminAuth, (_req, res) => {
  const db     = getDb();
  const guests = db.guestList || [];
  let totalInvited = 0, attending = 0, declined = 0, pending = 0;
  guests.forEach(g => {
    totalInvited++;
    if      (g.rsvpStatus === 'attending') attending++;
    else if (g.rsvpStatus === 'declined')  declined++;
    else                                   pending++;
    if (g.plusOneAllowed) {
      totalInvited++;
      if      (g.plusOneStatus === 'attending') attending++;
      else if (g.plusOneStatus === 'declined')  declined++;
      else                                      pending++;
    }
  });
  res.json({ totalInvited, attending, declined, pending, deadline: db.settings.rsvp_guest_deadline });
});

app.post('/api/admin/guestlist/import', requireAdminAuth, csvUpload.single('csv'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'CSV file required' });
  const text = req.file.buffer.toString('utf8');
  const rows = parseCsv(text);
  if (!rows.length) return res.status(400).json({ error: 'CSV is empty or has no data rows' });

  const db = getDb();
  if (!db.guestList) db.guestList = [];
  if (!db.parties)   db.parties   = [];

  const partyMap = {};
  db.parties.forEach(p => { partyMap[p.name.toLowerCase()] = p.id; });

  let added = 0;
  rows.forEach(row => {
    const name       = (row['name'] || row['guest name'] || row['full name'] || '').trim();
    const partyName  = (row['party'] || row['group'] || row['party name'] || row['party/group'] || name).trim();
    const plusRaw    = (row['plus one'] || row['plus_one'] || row['plusone'] || row['plus 1'] || '').toLowerCase();
    const plusOne    = ['yes', 'true', '1', 'y'].includes(plusRaw);
    if (!name) return;

    const key = partyName.toLowerCase();
    if (!partyMap[key]) {
      const pid = uuidv4();
      db.parties.push({ id: pid, name: partyName, submittedAt: null, submittedBy: null });
      partyMap[key] = pid;
    }

    db.guestList.push({
      id: uuidv4(), name, partyId: partyMap[key],
      plusOneAllowed: plusOne, rsvpStatus: 'pending',
      plusOneName: null, plusOneStatus: null, updatedAt: null, notes: ''
    });
    added++;
  });

  writeDb(db);
  res.json({ success: true, added });
});

app.post('/api/admin/guestlist/guest', requireAdminAuth, (req, res) => {
  const { name, partyId, partyName, plusOneAllowed } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Name is required' });
  const db = getDb();
  if (!db.guestList) db.guestList = [];
  if (!db.parties)   db.parties   = [];

  let pid = partyId;
  if (!pid && partyName && partyName.trim()) {
    pid = uuidv4();
    db.parties.push({ id: pid, name: partyName.trim(), submittedAt: null, submittedBy: null });
  }
  if (!pid) return res.status(400).json({ error: 'Party name or ID is required' });
  const party = db.parties.find(p => p.id === pid);
  if (!party) return res.status(400).json({ error: 'Party not found' });

  const guest = {
    id: uuidv4(), name: name.trim(), partyId: pid,
    plusOneAllowed: plusOneAllowed === true || plusOneAllowed === 'true',
    rsvpStatus: 'pending', plusOneName: null, plusOneStatus: null, updatedAt: null, notes: ''
  };
  db.guestList.push(guest);
  writeDb(db);
  res.json({ success: true, guest, party });
});

app.put('/api/admin/guestlist/guest/:id', requireAdminAuth, (req, res) => {
  const db    = getDb();
  const guest = (db.guestList || []).find(g => g.id === req.params.id);
  if (!guest) return res.status(404).json({ error: 'Guest not found' });
  const { name, plusOneAllowed, notes } = req.body;
  if (name            !== undefined) guest.name           = name.trim();
  if (plusOneAllowed  !== undefined) guest.plusOneAllowed = plusOneAllowed === true || plusOneAllowed === 'true';
  if (notes           !== undefined) guest.notes          = notes.trim();
  writeDb(db);
  res.json({ success: true, guest });
});

app.delete('/api/admin/guestlist/guest/:id', requireAdminAuth, (req, res) => {
  const db  = getDb();
  const idx = (db.guestList || []).findIndex(g => g.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Guest not found' });
  const [removed] = db.guestList.splice(idx, 1);
  if (!(db.guestList || []).some(g => g.partyId === removed.partyId)) {
    db.parties = (db.parties || []).filter(p => p.id !== removed.partyId);
  }
  writeDb(db);
  res.json({ success: true });
});

app.delete('/api/admin/guestlist/party/:partyId', requireAdminAuth, (req, res) => {
  const { partyId } = req.params;
  const db  = getDb();
  const idx = (db.parties || []).findIndex(p => p.id === partyId);
  if (idx === -1) return res.status(404).json({ error: 'Party not found' });
  db.parties.splice(idx, 1);
  db.guestList = (db.guestList || []).filter(g => g.partyId !== partyId);
  writeDb(db);
  res.json({ success: true });
});

// Admin-only silent update of a party's RSVP fields — unlike POST /api/rsvp/party/:partyId
// (the guest-facing submission endpoint), this never sends a confirmation email. Exists for
// corrections and for restoring a party's RSVP data (e.g. after a backup/restore) without
// re-notifying the guest.
app.put('/api/admin/guestlist/party/:partyId', requireAdminAuth, (req, res) => {
  const db    = getDb();
  const party = (db.parties || []).find(p => p.id === req.params.partyId);
  if (!party) return res.status(404).json({ error: 'Party not found' });

  const { email, phone, dietary, message, songUri, songName, events, submittedAt, submittedBy } = req.body;
  if (email !== undefined) {
    const cleanEmail = String(email).trim();
    if (cleanEmail && !isValidEmailList(cleanEmail)) return res.status(400).json({ error: 'That email address doesn\'t look right.' });
  }
  if (email       !== undefined) party.email       = tidyEmailList(email);
  if (phone       !== undefined) party.phone       = String(phone).trim();
  if (dietary     !== undefined) party.dietary     = String(dietary).trim();
  if (message     !== undefined) party.message     = String(message).trim();
  if (songUri     !== undefined) party.songUri     = String(songUri).trim();
  if (songName    !== undefined) party.songName    = String(songName).trim();
  if (events      !== undefined) party.events      = Array.isArray(events) ? events : [];
  if (submittedAt !== undefined) party.submittedAt = submittedAt;
  if (submittedBy !== undefined) party.submittedBy = submittedBy;
  writeDb(db);
  res.json({ success: true, party });
});

// Bulk-add emails to groups that have NOT RSVPed. Body: { text } with one line per group:
// "Group name<TAB or |>email1, email2". Groups that already RSVPed are never touched (their
// email is whatever they typed themselves). Silent — sends nothing. dryRun previews only.
app.post('/api/admin/guestlist/emails/bulk', requireAdminAuth, (req, res) => {
  const { text, dryRun } = req.body || {};
  const db = getDb();
  const byName = {};
  (db.parties || []).forEach(p => { byName[p.name.trim().toLowerCase()] = p; });
  const result = { updated: [], alreadyRsvped: [], notFound: [], invalid: [] };
  String(text || '').split(/\r?\n/).forEach(line => {
    if (!line.trim()) return;
    const m = line.match(/^(.*?)\s*(?:\t|\|)\s*(.*)$/);
    if (!m) { result.invalid.push(line.trim()); return; }
    const name = m[1].trim(), emails = m[2].trim();
    const party = byName[name.toLowerCase()];
    if (!party) { result.notFound.push(name); return; }
    if (party.submittedAt) { result.alreadyRsvped.push(party.name); return; }
    if (!isValidEmailList(emails)) { result.invalid.push(line.trim()); return; }
    const tidy = tidyEmailList(emails);
    if (!dryRun) party.email = tidy;
    result.updated.push({ name: party.name, email: tidy });
  });
  if (!dryRun && result.updated.length) writeDb(db);
  res.json({ success: true, dryRun: !!dryRun, ...result });
});

app.put('/api/admin/guestlist/guest/:id/rsvp', requireAdminAuth, (req, res) => {
  const db    = getDb();
  const guest = (db.guestList || []).find(g => g.id === req.params.id);
  if (!guest) return res.status(404).json({ error: 'Guest not found' });
  const { rsvpStatus, plusOneStatus, plusOneName } = req.body;
  const validStatuses = ['pending', 'attending', 'declined'];
  if (rsvpStatus && validStatuses.includes(rsvpStatus)) {
    guest.rsvpStatus = rsvpStatus;
    guest.updatedAt  = new Date().toISOString();
  }
  if (plusOneStatus !== undefined) guest.plusOneStatus = validStatuses.includes(plusOneStatus) ? plusOneStatus : null;
  if (plusOneName   !== undefined) guest.plusOneName   = plusOneName || null;
  writeDb(db);
  res.json({ success: true, guest });
});

app.get('/api/admin/guestlist/export', requireAdminAuth, (_req, res) => {
  const db      = getDb();
  const guests  = db.guestList || [];
  const parties = db.parties   || [];
  const q = v => `"${String(v || '').replace(/"/g, '""')}"`;
  const headers = ['Name', 'Party', 'RSVP Status', 'Email', 'Phone', 'Dietary Restrictions', 'Song Choice', 'Submitted At'];
  const rows = [];

  guests.forEach(g => {
    const party       = parties.find(p => p.id === g.partyId);
    const partyName   = party ? party.name          : '';
    const email       = party ? (party.email    || '') : '';
    const phone       = party ? (party.phone    || '') : '';
    const dietary     = party ? (party.dietary  || '') : '';
    const songName    = party ? (party.songName || '') : '';
    const submittedAt = party ? (party.submittedAt || '') : '';

    rows.push([q(g.name), q(partyName), q(g.rsvpStatus), q(email), q(phone), q(dietary), q(songName), q(submittedAt)].join(','));

    if (g.plusOneAllowed && g.plusOneName) {
      rows.push([q(g.plusOneName), q(partyName), q(g.plusOneStatus || 'pending'), q(email), q(phone), q(dietary), q(''), q(submittedAt)].join(','));
    }
  });

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="guest-list.csv"');
  res.send([headers.map(h => q(h)).join(','), ...rows].join('\n'));
});

app.get('/api/admin/guestlist/responses', requireAdminAuth, (_req, res) => {
  const db      = getDb();
  const guests  = db.guestList || [];
  const submitted = (db.parties || []).filter(p => p.submittedAt);

  const results = submitted.map(p => ({
    partyId:     p.id,
    partyName:   p.name,
    submittedAt: p.submittedAt,
    email:       p.email    || '',
    phone:       p.phone    || '',
    dietary:     p.dietary  || '',
    songName:    p.songName || '',
    songUri:     p.songUri  || '',
    message:     p.message  || '',
    events:      p.events   || [],
    members:     guests.filter(g => g.partyId === p.id).map(g => ({
      name:           g.name,
      rsvpStatus:     g.rsvpStatus,
      plusOneName:    g.plusOneName    || '',
      plusOneStatus:  g.plusOneStatus  || '',
      plusOneAllowed: g.plusOneAllowed
    }))
  }));

  res.json(results);
});

app.post('/api/admin/guestlist/settings', requireAdminAuth, (req, res) => {
  const db = getDb();
  if (req.body.rsvp_guest_deadline !== undefined) {
    db.settings.rsvp_guest_deadline = req.body.rsvp_guest_deadline || null;
  }
  writeDb(db);
  res.json({ success: true, deadline: db.settings.rsvp_guest_deadline });
});

// ---------------------------------------------------------------------------
// Backups — admin download (data + photos + music) and a weekly email of the data
// ---------------------------------------------------------------------------
// Secrets are taken out of every backup: the password hashes, the website password typed for
// the emails, and the Spotify token. To restore, put the guest data back into the live
// db.json (or use the silent PUT /api/admin/guestlist/party/:partyId), not over it wholesale.
const BACKUP_EMAIL_TO = process.env.BACKUP_EMAIL_TO || 'jackonhl@gmail.com';   // 'off' disables
const BACKUP_EVERY_MS = 7 * 24 * 60 * 60 * 1000;

function backupData(db) {
  const copy = JSON.parse(JSON.stringify(db));
  if (copy.settings) {
    delete copy.settings.site_password;
    delete copy.settings.admin_password;
    delete copy.settings.emailSitePassword;
    delete copy.settings.spotifyRefreshToken;
  }
  copy._backup = {
    takenAt: new Date().toISOString(),
    note: 'Password hashes, the emailed website password and the Spotify token are removed on purpose.'
  };
  return copy;
}

function guestListCsv(db) {
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const parties = db.parties || [];
  const rows = [['Name', 'Party', 'RSVP Status', 'Email', 'Phone', 'Dietary Restrictions', 'Song Choice',
                 'Events', 'Message', 'Notes', 'Submitted At (UTC)'].map(q).join(',')];
  (db.guestList || []).forEach(g => {
    const p = parties.find(x => x.id === g.partyId) || {};
    const rest = [p.email, p.phone, p.dietary, p.songName, (p.events || []).join(', '), p.message, g.notes, p.submittedAt];
    rows.push([g.name, p.name, g.rsvpStatus, ...rest].map(q).join(','));
    if (g.plusOneAllowed && g.plusOneName) rows.push([g.plusOneName, p.name, g.plusOneStatus || 'pending', ...rest].map(q).join(','));
  });
  return '﻿' + rows.join('\r\n');   // BOM so Excel reads accents correctly
}

function backupSummary(db) {
  const parties = db.parties || [];
  const guests  = db.guestList || [];
  return {
    groups:    parties.length,
    responded: parties.filter(p => p.submittedAt).length,
    guests:    guests.length + guests.filter(g => g.plusOneAllowed).length,
    attending: guests.filter(g => g.rsvpStatus === 'attending').length +
               guests.filter(g => g.plusOneAllowed && g.plusOneStatus === 'attending').length
  };
}

function backupStamp(d = new Date()) {
  return d.toISOString().slice(0, 16).replace('T', '_').replace(':', '-');   // 2026-12-11_20-30 (UTC)
}

app.get('/api/admin/backup/download', requireAdminAuth, (req, res) => {
  const db    = getDb();
  const stamp = backupStamp();
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="wedding-website-backup-${stamp}.zip"`);
  const zip = archiver('zip', { zlib: { level: 6 } });
  zip.on('error', err => { console.error('Backup zip failed:', err.message); res.destroy(err); });
  zip.pipe(res);
  const sum = backupSummary(db);
  zip.append(JSON.stringify(backupData(db), null, 2), { name: 'data/db-backup.json' });
  zip.append(guestListCsv(db), { name: 'Guest List.csv' });
  zip.append(
    `Jack & Maja wedding website backup\nTaken: ${new Date().toISOString()} (UTC)\n\n` +
    `${sum.groups} groups, ${sum.guests} invited guests, ${sum.responded} groups RSVPed, ${sum.attending} attending.\n\n` +
    `data/db-backup.json  - all site data (guest list, RSVPs, emails, schedule, details...). Passwords and tokens removed.\n` +
    `Guest List.csv       - one row per guest, opens in Excel.\n` +
    `Images/, audio/      - every uploaded photo and the background music.\n`,
    { name: 'README.txt' });
  if (fs.existsSync(imagesDir)) zip.directory(imagesDir, 'Images');
  if (fs.existsSync(audioDir))  zip.directory(audioDir, 'audio');
  zip.finalize();
});

async function sendBackupEmail(reason) {
  const db  = getDb();
  const sum = backupSummary(db);
  const now = new Date();
  const label = now.toLocaleDateString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric' });
  const stamp = backupStamp(now);
  const result = await resend.emails.send({
    from:    'Jack & Maja Website <noreply@majaandjack.ca>',
    to:      emailList(BACKUP_EMAIL_TO),
    subject: `Wedding website backup — ${label}`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1f2937;line-height:1.6;">
      <p><strong>Backup of majaandjack.ca</strong> (${escEmail(reason)})</p>
      <p>${sum.groups} groups &middot; ${sum.guests} invited guests &middot; ${sum.responded} groups RSVPed &middot; ${sum.attending} attending</p>
      <p>Attached: <strong>Guest List.csv</strong> (opens in Excel) and <strong>db-backup.json</strong> (all site data, for restoring).
      Passwords and tokens are left out on purpose. Photos and music aren't attached because they're too big for email;
      use <em>Download Full Backup</em> in the admin panel for those.</p>
    </div>`,
    attachments: [
      { filename: `Guest List ${stamp}.csv`,  content: Buffer.from(guestListCsv(db), 'utf8').toString('base64') },
      { filename: `db-backup-${stamp}.json`, content: Buffer.from(JSON.stringify(backupData(db), null, 2), 'utf8').toString('base64') }
    ]
  });
  if (result && result.error) throw new Error(result.error.message || 'Send failed');
  const db2 = getDb();                        // fresh read so nothing saved meanwhile is lost
  db2.settings.lastBackupEmailAt = now.toISOString();
  writeDb(db2);
  return now.toISOString();
}

app.get('/api/admin/backup/status', requireAdminAuth, (_req, res) => {
  const db = getDb();
  res.json({ to: BACKUP_EMAIL_TO, lastBackupEmailAt: db.settings.lastBackupEmailAt || null, everyDays: 7 });
});

app.post('/api/admin/backup/email-now', requireAdminAuth, async (_req, res) => {
  if (BACKUP_EMAIL_TO === 'off') return res.status(400).json({ error: 'Backup emails are turned off (BACKUP_EMAIL_TO=off).' });
  try {
    const at = await sendBackupEmail('sent from the admin panel');
    res.json({ success: true, to: BACKUP_EMAIL_TO, lastBackupEmailAt: at });
  } catch (err) {
    res.status(500).json({ error: 'Backup email failed: ' + err.message });
  }
});

// Weekly: checked hourly (and a minute after start-up); sends when the last backup email is
// 7+ days old or there has never been one. The date is stored in db.json, so redeploys
// don't cause extra or missed backups. Skipped where no Resend key is set (local dev).
async function weeklyBackupCheck() {
  if (BACKUP_EMAIL_TO === 'off' || !process.env.RESEND_API_KEY) return;
  try {
    const last = getDb().settings.lastBackupEmailAt;
    if (last && Date.now() - new Date(last).getTime() < BACKUP_EVERY_MS) return;
    await sendBackupEmail('weekly automatic backup');
    console.log('Weekly backup emailed to', BACKUP_EMAIL_TO);
  } catch (err) {
    console.error('Weekly backup email failed:', err.message);
  }
}
setTimeout(weeklyBackupCheck, 60 * 1000);
setInterval(weeklyBackupCheck, 60 * 60 * 1000);

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
app.listen(PORT, () => {
  console.log(`\n  Wedding website → http://localhost:${PORT}`);
  console.log(`  Admin panel     → http://localhost:${PORT}/admin\n`);
});
