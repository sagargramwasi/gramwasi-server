// @ts-nocheck
// ============================================================================
// GramWasi server — Supabase Edge Functions bundle (Deno runtime)
// ----------------------------------------------------------------------------
// Ye EK self-contained file hai: andar ~/workspace/insta-clone/server/server.js
// ka pura code hai (Node http style handleRequest), upar ek chhota sa shim
// layer (process.env + require + __dirname) aur neeche ek fetch adapter jo
// Supabase Edge Function ki request ko Node-style req/res me badal deta hai.
// Deploy: Supabase Dashboard -> Edge Functions -> new function "api" ->
// is file ka content paste -> Verify JWT OFF -> secret ADMIN_KEY set karo.
// URL: https://fmkcmxaocciqnzegbzxk.supabase.co/functions/v1/api
// ============================================================================

import * as __gwHttp from "node:http";
import * as __gwFs from "node:fs";
import * as __gwPath from "node:path";
import * as __gwCrypto from "node:crypto";
import * as __gwHttps from "node:https";
import * as __gwTls from "node:tls";
import * as __gwZlib from "node:zlib";
import { Buffer as __gwBuffer } from "node:buffer";
import { EventEmitter as __gwEventEmitter } from "node:events";

// Buffer global (server code bare `Buffer` use karta hai)
globalThis.Buffer = __gwBuffer;

// ---------- process shim (server code ke chalne se PEHLE) ----------
// Supabase Edge Functions SUPABASE_URL aur SUPABASE_ANON_KEY khud inject
// karti hai; ADMIN_KEY / TELEGRAM_* function secrets se aayenge. Sirf wahi
// keys set hoti hain jo sach me maujud hain.
{
  const __gwEnv = {};
  for (const __gwK of ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "ADMIN_KEY", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "SMTP_URL", "RESEND_API_KEY", "BREVO_API_KEY", "MAIL_FROM", "MAIL_FROM_EMAIL", "FAST2SMS_API_KEY", "FAST2SMS_SENDER_ID", "FAST2SMS_TEMPLATE_ID"]) {
    const __gwV = Deno.env.get(__gwK);
    if (__gwV !== undefined) __gwEnv[__gwK] = __gwV;
  }
  try {
    globalThis.process = { env: __gwEnv };
  } catch (__gwE) {
    // Kuch runtimes me process replace nahi hota — to usi ke env me ghused do.
    try {
      for (const __gwK of Object.keys(__gwEnv)) globalThis.process.env[__gwK] = __gwEnv[__gwK];
    } catch (__gwE2) { /* shim na lage to server apne defaults se chalega */ }
  }
}

// ---------- require shim ----------
// server.js CommonJS hai: top par require('http'|'fs'|'path'|'crypto') aur
// beech me require('https') / require('tls') (mail + telegram paths). Teeno
// asal node: modules se jude hain — crypto (password hashing) bilkul asli hai.
const __gwModules = {
  "http": __gwHttp,
  "fs": __gwFs,
  "path": __gwPath,
  "crypto": __gwCrypto,
  "https": __gwHttps,
  "tls": __gwTls,
  "zlib": __gwZlib,
};
const require = (id) => {
  if (Object.prototype.hasOwnProperty.call(__gwModules, id)) return __gwModules[id];
  throw new Error("GramWasi bundle: unsupported require('" + id + "')");
};

// __dirname sirf DATA_FILE (file-mode fallback) aur /admin static path ke
// liye chahiye. Supabase mode me file storage use hi nahi hota; ye path
// sirf isliye hai taaki module top-level crash na kare.
const __dirname = new URL(".", import.meta.url).pathname;

// ============================================================================
// GramWasi backend server — zero-dependency Node.js
// Run: node server.js   (PORT env, default 8080)
// Data: SUPABASE_URL + SUPABASE_ANON_KEY set ho to Supabase (permanent, shared),
// warna data.json file next to this file (ya VERCEL/NETLIFY par /tmp).
// Admin API key: header x-admin-key (sirf env ADMIN_KEY se — koi default nahi)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const PORT = process.env.PORT || 8080;
const ADMIN_KEY = process.env.ADMIN_KEY || ''; // v4.3.2: default key hata di — env na ho to key-auth band
const ADMIN_DEFAULT_ID = 'sagarjha'; // Admin Panel login ID (Sagar ki chuni ID; setup par db.adminId me store hoti hai)
// v3.9: Admin ID db.adminId se aati hai. Purane db me adminPassHash ho par
// adminId na ho (v3.8 fixed 'sagar' wala setup) to ID 'sagarjha' maano —
// password wahi rahega, setup dobara nahi khulega.
function adminId() { return (db && db.adminId) ? String(db.adminId).toLowerCase() : ADMIN_DEFAULT_ID; }
// v4.3.2: Admin ID 'sagar' aur 'sagarjha' dono chalegi (purana setup 'sagar' se
// hua tha, panel hint 'sagarjha' hai) — asli secret password hai.
function adminIdOk(id) { id = String(id || '').toLowerCase(); return id === 'sagar' || id === 'sagarjha' || id === adminId(); }
function adminKeyOk(req) { return !!ADMIN_KEY && tsEq((req.headers || {})['x-admin-key'] || '', ADMIN_KEY); }
const GW_OWNER = 'sagarjha'; // Owner account — sirf isko extra powers (rename/verify/delete)
function isOwnerUser(u) { return !!u && (u.username === GW_OWNER || (db.owners || []).indexOf(u.username) >= 0); }
const DATA_FILE = process.env.GRAMWASI_DATA_FILE || (process.env.VERCEL || process.env.NETLIFY ? '/tmp/gramwasi-data.json' : path.join(__dirname, 'data.json'));

// ---------- Storage ----------
// Do mode hai:
//  1) SUPABASE (permanent + sab serverless instances ke beech shared):
//     env SUPABASE_URL + SUPABASE_ANON_KEY set ho to pura DB ek hi jagah rehta
//     hai — Supabase table public.app_state, sirf ek row (id=1), column data
//     (jsonb) me pura DB object (wahi shape jo data.json me hota tha).
//     Netlify par /tmp wali dikkat (ek instance ka banaya account dusre
//     instance ko nahi dikhta) isiliye khatam ho jati hai.
//  2) FILE (fallback, pehle jaisa behaviour): GRAMWASI_DATA_FILE set ho to wo
//     path, VERCEL/NETLIFY par /tmp/gramwasi-data.json, warna server ke paas
//     wali data.json.
const SUPABASE_URL = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || ''; // v4.3.2: service-role pehle (RLS lockdown ke baad bhi chalega)
const SUPABASE_ON = !!(SUPABASE_URL && SUPABASE_KEY);

let db = { users: [], posts: [], messages: [], stories: [], notifications: [], reports: [], owners: [], signals: [], ytLikes: {}, seq: 1 };
let dbReady = false;   // pehli load koshish ho chuki hai
let dbHasData = false; // db me asli loaded/seed data aa chuka hai (khali initial object nahi)
let dbLoading = null;  // chal rahi load ka promise (duplicate load rokne ke liye)
let lastLoadAt = 0;    // aakhri successful load/save ka time (ms)
let pendingSaves = 0;  // chal rahe Supabase saves ki ginti
let sbHasRow = false;  // Supabase me app_state ki row (id=1) maujud hai
let dbLoadOk = false;  // Supabase se ASAL data load hua hai — jab tak false, ye instance save NAHI karega (blind instance kabhi asli data overwrite nahi kar sakta)

function seedData() {
  const d = { users: [], posts: [], messages: [], stories: [], notifications: [], reports: [], owners: [], signals: [], ytLikes: {}, seq: 1 };
  const mk = (u, name, verified) => ({
    id: d.seq++, username: u, name, bio: '', avatar: 'https://picsum.photos/seed/' + u + '/150/150',
    passwordHash: hash('seed-' + crypto.randomBytes(16).toString('hex')), // v4.3.2: seed password random (demo123 jaisa known password nahi) verified: !!verified, blocked: false,
    followers: [], following: [], acceptedChats: [], blockedUsers: [], chatCleared: {}, lastSeen: 0, note: '', noteAt: 0, createdAt: Date.now()
  });
  d.users.push(mk('demo', 'Demo User', true), mk('aarav_sharma', 'Aarav Sharma', true),
    mk('priya_singh', 'Priya Singh', false), mk('rohit_kumar', 'Rohit Kumar', false));
  ensureSeedReels(d);
  return d;
}

// ===== v15: 100 wallpaper + bhagwan posts (ek baar seed) =====
const WP15 = [
["https://thumb.wikimedia.org/wikipedia/commons/thumb/0/0c/Attributed_to_Khushala%2C_Indian%2C_active_late_18th_century_-_The_Gods_Sing_and_Dance_for_Shiva_and_Parvati_-_Google_Art_Project.jpg/960px-Attributed_to_Khushala%2C_Indian%2C_active_late_18th_century_-_The_Gods_Sing_and_Dance_for_Shiva_and_Parvati_-_Google_Art_Project.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🕉️ Mahadev ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/1/15/The_Goddess_Bhairavi_Devi_with_Shiva_MET_DP257990.jpg/960px-The_Goddess_Bhairavi_Devi_with_Shiva_MET_DP257990.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🕉️ Mahadev ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/5/51/Shiva_Painting_1.jpg/960px-Shiva_Painting_1.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🕉️ Mahadev ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/6/6e/Krishna_Holds_Up_Mount_Govardhan_to_Shelter_the_Villagers_of_Braj%2C_ca.1590%E2%80%9395%2C_The_Met.jpg/960px-Krishna_Holds_Up_Mount_Govardhan_to_Shelter_the_Villagers_of_Braj%2C_ca.1590%E2%80%9395%2C_The_Met.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🪔 Shri Krishna ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/2/27/Dasavataralu_-_Krishna_avatar_of_Lord_Vishnu_on_Sri_Venkateshwara_temple%2C_Guntur.jpg/960px-Dasavataralu_-_Krishna_avatar_of_Lord_Vishnu_on_Sri_Venkateshwara_temple%2C_Guntur.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🪔 Shri Krishna ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a0/Maker_unknown%2C_India_-_Krishna_and_Radha_-_Google_Art_Project.jpg/960px-Maker_unknown%2C_India_-_Krishna_and_Radha_-_Google_Art_Project.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🪔 Shri Krishna ✨ #bhakti #god #wallpaper"],
["https://upload.wikimedia.org/wikipedia/commons/a/a8/Ganesha_Painting_at_a_Temple_in_Bhadrachalam.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail_unscaled", "🙏 Ganpati Bappa ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/2/27/Ganesha_Sarasvati_Poona_painting_1800-05.jpg/960px-Ganesha_Sarasvati_Poona_painting_1800-05.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🙏 Ganpati Bappa ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/e/e0/Painting_of_Ganesha_at_Bhimbetka.jpg/960px-Painting_of_Ganesha_at_Bhimbetka.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🙏 Ganpati Bappa ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/f/ff/Unknown_%28Indian%29_-_Durga_-_71.305_-_Detroit_Institute_of_Arts.jpg/960px-Unknown_%28Indian%29_-_Durga_-_71.305_-_Detroit_Institute_of_Arts.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🔱 Maa Durga ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a2/Unknown_%28Indian%29_-_Durga_-_71.306_-_Detroit_Institute_of_Arts.jpg/960px-Unknown_%28Indian%29_-_Durga_-_71.306_-_Detroit_Institute_of_Arts.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🔱 Maa Durga ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/4/4a/Painting_of_Durga%2C_1820.jpg/960px-Painting_of_Durga%2C_1820.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🔱 Maa Durga ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/2/26/Hanuman_painting_c1920.jpg/960px-Hanuman_painting_c1920.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🙏 Bajrangbali ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/d/d7/Rama_and_Hanuman_fighting_Ravana%2C_an_album_painting_on_paper%2C_c1820.jpg/960px-Rama_and_Hanuman_fighting_Ravana%2C_an_album_painting_on_paper%2C_c1820.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🙏 Bajrangbali ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/7/7d/Painting_depicting_Hanuman%2C_Durga%2C_and_Bhairava.jpg/960px-Painting_depicting_Hanuman%2C_Durga%2C_and_Bhairava.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🙏 Bajrangbali ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/1/1c/Dasavataralu_-_Rama_avatar_of_Lord_Vishnu_on_Sri_Venkateshwara_temple%2C_Guntur.jpg/960px-Dasavataralu_-_Rama_avatar_of_Lord_Vishnu_on_Sri_Venkateshwara_temple%2C_Guntur.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🏹 Shri Ram ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/1/19/RAMA_SITA_-OIL_PAINTING_BY_RAJASEKHARAN.jpg/960px-RAMA_SITA_-OIL_PAINTING_BY_RAJASEKHARAN.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🏹 Shri Ram ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/9/9d/Rama_Zadi_Temple_%2801%29.jpg/960px-Rama_Zadi_Temple_%2801%29.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🏹 Shri Ram ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/7/79/Siddha_Lakshmi_-_Google_Art_Project.jpg/960px-Siddha_Lakshmi_-_Google_Art_Project.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🪔 Maa Lakshmi ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/8/8d/Nathdwara_Painting_showing_Sheshayi_Vishnu_and_Lakshmi%2C_provenance_unknown%2C_Government_Museum_and_Art_Gallery%2C_Chandigarh.jpg/960px-Nathdwara_Painting_showing_Sheshayi_Vishnu_and_Lakshmi%2C_provenance_unknown%2C_Government_Museum_and_Art_Gallery%2C_Chandigarh.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🪔 Maa Lakshmi ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a6/Raja_Ravi_Varma%2C_Goddess_Lakshmi%2C_1896.jpg/960px-Raja_Ravi_Varma%2C_Goddess_Lakshmi%2C_1896.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🪔 Maa Lakshmi ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/1/1a/Raja_Ravi_Varma%2C_Goddess_Saraswati.jpg/960px-Raja_Ravi_Varma%2C_Goddess_Saraswati.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🎵 Maa Saraswati ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/3/30/Saraswati_Pata.jpg/960px-Saraswati_Pata.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🎵 Maa Saraswati ✨ #bhakti #god #wallpaper"],
["https://upload.wikimedia.org/wikipedia/commons/3/31/Goddess_Saraswati_-_Raja_Ravi_Varma.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail_unscaled", "🎵 Maa Saraswati ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/3/3c/Dasavataralu_-_The_Main_avatar_of_Lord_Vishnu_on_Sri_Venkateshwara_temple%2C_Guntur.jpg/960px-Dasavataralu_-_The_Main_avatar_of_Lord_Vishnu_on_Sri_Venkateshwara_temple%2C_Guntur.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🙏 Shri Vishnu ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/e/e1/India%2C_Calcutta%2C_Kalighat_painting%2C_19th_century_-_Trivikramapada_%28Three_Steps_of_Vishnu%29_-_2003.165_-_Cleveland_Museum_of_Art.jpg/960px-India%2C_Calcutta%2C_Kalighat_painting%2C_19th_century_-_Trivikramapada_%28Three_Steps_of_Vishnu%29_-_2003.165_-_Cleveland_Museum_of_Art.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🙏 Shri Vishnu ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b0/Dasavataralu_-_Varaha_avatar_of_Lord_Vishnu_on_Sri_Venkateshwara_temple%2C_Guntur.jpg/960px-Dasavataralu_-_Varaha_avatar_of_Lord_Vishnu_on_Sri_Venkateshwara_temple%2C_Guntur.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🙏 Shri Vishnu ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b3/India%2C_Calcutta%2C_Kalighat_painting%2C_19th_century_-_Kali_-_2003.163_-_Cleveland_Museum_of_Art.jpg/960px-India%2C_Calcutta%2C_Kalighat_painting%2C_19th_century_-_Kali_-_2003.163_-_Cleveland_Museum_of_Art.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🔱 Maa Kali ✨ #bhakti #god #wallpaper"],
["https://upload.wikimedia.org/wikipedia/commons/4/47/Kalighat_pictures_sep_sheets_81.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail_unscaled", "🔱 Maa Kali ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/c/c4/Unidentified_-_Kali_-_2021.344_-_Metropolitan_Museum_of_Art.jpg/960px-Unidentified_-_Kali_-_2021.344_-_Metropolitan_Museum_of_Art.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🔱 Maa Kali ✨ #bhakti #god #wallpaper"],
["https://upload.wikimedia.org/wikipedia/commons/3/33/Fresco_depicting_Kartikeya_from_the_Veer_Bhan_Da_Shivala%2C_Amritsar%2C_circa_late-19th_century.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail_unscaled", "🙏 Kartikeya ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/3/3b/Kartikeya.jpg/960px-Kartikeya.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🙏 Kartikeya ✨ #bhakti #god #wallpaper"],
["https://upload.wikimedia.org/wikipedia/commons/8/89/Skanda_Kartikeya.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail_unscaled", "🙏 Kartikeya ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/9/9c/Radha_and_Krishna_in_the_boat_of_love_-_Google_Art_Project.jpg/960px-Radha_and_Krishna_in_the_boat_of_love_-_Google_Art_Project.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "💙 Radha Krishna ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/9/9d/Radha%2C_Krishna_and_the_gopis%2C_Bharatiya_Lok_Kala_Museum%2C_Udaipur%2C_India.jpg/960px-Radha%2C_Krishna_and_the_gopis%2C_Bharatiya_Lok_Kala_Museum%2C_Udaipur%2C_India.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "💙 Radha Krishna ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/7/73/Radha-_Krishna%2C_Kalighat_Painting.jpg/960px-Radha-_Krishna%2C_Kalighat_Painting.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "💙 Radha Krishna ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/5/50/Deities_enshrined_in_the_Jagannath_Temple.jpg/960px-Deities_enshrined_in_the_Jagannath_Temple.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🙏 Jagannath ✨ #bhakti #god #wallpaper"],
["https://upload.wikimedia.org/wikipedia/commons/6/62/Lord_Jagannath_Patachitra.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail_unscaled", "🙏 Jagannath ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/d/db/Balarama%2C_Subhadra_and_Jagannath_in_the_temple_at_Puri%2C_with_Wellcome_V0017732.jpg/960px-Balarama%2C_Subhadra_and_Jagannath_in_the_temple_at_Puri%2C_with_Wellcome_V0017732.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🙏 Jagannath ✨ #bhakti #god #wallpaper"],
["https://upload.wikimedia.org/wikipedia/commons/2/2e/Sai_Baba_by_Mr._Vasant_A_Mali.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail_unscaled", "🙏 Sai Baba ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/7/7b/Sai_baba_side_view.jpg/960px-Sai_baba_side_view.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🙏 Sai Baba ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/2/26/Kuang_Chee_Tng_Buddhist%2C_Moulmein_Church_of_Christ_%26_Sathya_Sai_Baba_Centre.jpg/960px-Kuang_Chee_Tng_Buddhist%2C_Moulmein_Church_of_Christ_%26_Sathya_Sai_Baba_Centre.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🙏 Sai Baba ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/1/11/Information_board_at_Venkateswara_Temple_in_Midhilapuri_VUDA_colony.JPG/960px-Information_board_at_Venkateswara_Temple_in_Midhilapuri_VUDA_colony.JPG?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🙏 Tirupati Balaji ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/e/e4/Dasavataralu_-Gautam_Buddha_avatar_of_Lord_Vishnu_on_Sri_Venkateshwara_temple%2C_Guntur.jpg/960px-Dasavataralu_-Gautam_Buddha_avatar_of_Lord_Vishnu_on_Sri_Venkateshwara_temple%2C_Guntur.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🙏 Tirupati Balaji ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/7/76/Dasavataralu_-_Matsya_avatar_of_Lord_Vishnu_on_Sri_Venkateshwara_temple%2C_Guntur.jpg/960px-Dasavataralu_-_Matsya_avatar_of_Lord_Vishnu_on_Sri_Venkateshwara_temple%2C_Guntur.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🙏 Tirupati Balaji ✨ #bhakti #god #wallpaper"],
["https://upload.wikimedia.org/wikipedia/commons/d/df/Thomas_Daniell_%281749-1840%29_-_Puja_Performed_at_a_Temple_of_Shiva_-_732154_-_National_Trust.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail_unscaled", "🛕 Shiv Mandir ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/9/92/Shiva_temples_Dhakeshwari_Mandir_2_by_Ragib_Hasan.jpg/960px-Shiva_temples_Dhakeshwari_Mandir_2_by_Ragib_Hasan.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🛕 Shiv Mandir ✨ #bhakti #god #wallpaper"],
["https://thumb.wikimedia.org/wikipedia/commons/thumb/7/72/Thiruneelakudi_-_Shiva_painting_in_the_wall.JPG/960px-Thiruneelakudi_-_Shiva_painting_in_the_wall.JPG?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail", "🛕 Shiv Mandir ✨ #bhakti #god #wallpaper"],
["https://picsum.photos/seed/gwwp1/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp2/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp3/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp4/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp5/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp6/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp7/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp8/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp9/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp10/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp11/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp12/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp13/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp14/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp15/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp16/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp17/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp18/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp19/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp20/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp21/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp22/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp23/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp24/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp25/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp26/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp27/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp28/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp29/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp30/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp31/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp32/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp33/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp34/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp35/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp36/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp37/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp38/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp39/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp40/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp41/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp42/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp43/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp44/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp45/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp46/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp47/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp48/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp49/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp50/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp51/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"],
["https://picsum.photos/seed/gwwp52/720/1280", "🌄 Beautiful Wallpaper ✨ #wallpaper #nature #hd"]
];
function ensureWallpaperSeeds() {
  try {
    if (!dbHasData || db.wpSeededV15) return;
    if (SUPABASE_ON && !dbLoadOk) return;
    db.wpSeededV15 = true;
    const now = Date.now();
    WP15.forEach(function (w, i) {
      db.posts.push({ id: 'wp15_' + (i + 1), user: 'gramwasi', image: w[0], video: null,
        caption: w[1], likes: 0, likedBy: [], comments: [], seed: true, createdAt: now - i * 60000 });
    });
    saveDb();
  } catch (e) { console.warn('[wp15] seed fail:', (e && e.message) || e); }
}
function normalizeDb(d) {
  const out = { users: [], posts: [], messages: [], stories: [], notifications: [], reports: [], signals: [], ytLikes: {}, testResults: [], testBest: {}, tgPhones: {}, otps: {}, otpsEmail: {}, pendingLinks: {}, phoneTokens: {}, emailTokens: {}, liveTests: [], liveResults: {}, pdfs: [], userTokens: {}, seq: 1 };
  if (d && typeof d === 'object') {
    if (Array.isArray(d.users)) out.users = d.users;
    if (Array.isArray(d.posts)) out.posts = d.posts;
    if (Array.isArray(d.messages)) out.messages = d.messages;
    if (Array.isArray(d.stories)) out.stories = d.stories;
    if (Array.isArray(d.notifications)) out.notifications = d.notifications;
    if (Array.isArray(d.reports)) out.reports = d.reports;
    if (typeof d.seq === 'number' && d.seq > 0) out.seq = d.seq;
    if (d.pending && typeof d.pending === 'object') out.pending = d.pending;
    if (d.wpSeededV15 === true) out.wpSeededV15 = true;
    if (Array.isArray(d.owners)) out.owners = d.owners;
    if (Array.isArray(d.signals)) out.signals = d.signals;
    if (Array.isArray(d.testResults)) out.testResults = d.testResults;
    // v3.7: OTP login (Telegram) + leaderboard ke naye fields
    const plainObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
    if (plainObj(d.testBest)) out.testBest = d.testBest;
    if (plainObj(d.tgPhones)) out.tgPhones = d.tgPhones;
    if (plainObj(d.otps)) out.otps = d.otps;
    // v3.8: Email OTP fields
    if (plainObj(d.otpsEmail)) out.otpsEmail = d.otpsEmail;
    if (plainObj(d.pendingLinks)) out.pendingLinks = d.pendingLinks;
    if (plainObj(d.phoneTokens)) out.phoneTokens = d.phoneTokens;
    if (plainObj(d.emailTokens)) out.emailTokens = d.emailTokens;
    // v4.3.2: user session tokens (hashed) + media signing secret
    if (plainObj(d.userTokens)) out.userTokens = d.userTokens;
    if (typeof d.mediaSecret === 'string' && d.mediaSecret) out.mediaSecret = d.mediaSecret;
    // v3.8: Scheduled Live Tests (prize wale) + results
    if (Array.isArray(d.liveTests)) out.liveTests = d.liveTests;
    if (plainObj(d.liveResults)) out.liveResults = d.liveResults;
    // v4.3: Quiz Challenge 1v1 matches
    if (Array.isArray(d.challenges)) out.challenges = d.challenges.filter(x => x && typeof x === 'object' && x.id && Array.isArray(x.questions));
    // v3.8: Admin Panel ID+password login (hash + session tokens)
    if (typeof d.adminId === 'string' && d.adminId) out.adminId = d.adminId;
    if (typeof d.adminPassHash === 'string' && d.adminPassHash) out.adminPassHash = d.adminPassHash;
    if (typeof d.adminSalt === 'string' && d.adminSalt) out.adminSalt = d.adminSalt;
    if (plainObj(d.adminTokens)) out.adminTokens = d.adminTokens;
    if (plainObj(d.adminLoginFails)) out.adminLoginFails = d.adminLoginFails;
    // v3.9: Admin panel se badalne wale class banners
    if (plainObj(d.banners)) out.banners = d.banners;
    // v4.2: D.El.Ed. PDF Folder (admin panel se dali gayi PDF list)
    if (Array.isArray(d.pdfs)) out.pdfs = d.pdfs.filter(x => x && typeof x === 'object' && x.id && x.title);
    if (d.ytLikes && typeof d.ytLikes === 'object' && !Array.isArray(d.ytLikes)) {
      for (const k of Object.keys(d.ytLikes)) {
        if (Array.isArray(d.ytLikes[k])) out.ytLikes[k] = d.ytLikes[k].filter(x => typeof x === 'string').slice(-50);
      }
    }
    if (typeof d.tgOffset === 'number') out.tgOffset = d.tgOffset;
    if (typeof d.tgLastCheck === 'number') out.tgLastCheck = d.tgLastCheck;
  }
  // Migration: purane user records me display name nahi hota tha — name na
  // ho to username hi name maan lo (app har user ka name dikhata hai).
  out.users.forEach(u => { if (u && typeof u === 'object' && !u.name) u.name = u.username; });
  if (!Array.isArray(out.liveTests)) out.liveTests = [];
  out.liveTests = out.liveTests.map(normalizeLiveTestRec).filter(Boolean);
  if (!out.liveResults || typeof out.liveResults !== 'object' || Array.isArray(out.liveResults)) out.liveResults = {};
  out.posts.forEach(migratePost);
  out.messages.forEach(foldLegacyReaction);
  ensureSeedReels(out);
  return out;
}
// Post likes ka model: storage me likedBy (usernames) + baseLikes (seed/purani
// ginti) rehta hai; bahar hamesha likes = baseLikes + likedBy.length bhejte
// hain. Purane post jinme likedBy nahi hai: likes agar array hai to wahi
// likers the (likedBy ban jayenge), number hai to wahi baseLikes ban jayega.
function migratePost(post) {
  if (!post || typeof post !== 'object') return post;
  if (!Array.isArray(post.likedBy)) {
    if (Array.isArray(post.likes)) { post.likedBy = post.likes.slice(); post.baseLikes = 0; }
    else if (typeof post.likes === 'number') { post.likedBy = []; post.baseLikes = post.likes; }
    else post.likedBy = [];
  }
  if (typeof post.baseLikes !== 'number' || isNaN(post.baseLikes)) post.baseLikes = 0;
  if ('likes' in post) delete post.likes;
  if (!Array.isArray(post.comments)) post.comments = [];
  return post;
}
function postLikesCount(post) { migratePost(post); return (post.baseLikes || 0) + post.likedBy.length; }
// v2.0: Message reactions ab PER-USER map me rehti hain — m.reactions =
// { username: emoji }. v22 tak reaction sirf owner de sakta tha aur wo
// m.reaction / m.reactionBy (single) me store hota tha; purane messages ki
// wo reaction gayab na ho, isliye use map me fold kar dete hain (reactor =
// reactionBy, na ho to owner). Load (normalizeDb), react handler aur rename
// cascade — teeno jagah yahi fold chalta hai.
function foldLegacyReaction(m) {
  if (!m || typeof m !== 'object' || !m.reaction) return;
  if (!m.reactions || typeof m.reactions !== 'object' || Array.isArray(m.reactions)) m.reactions = {};
  const by = m.reactionBy || GW_OWNER;
  if (!m.reactions[by]) m.reactions[by] = m.reaction;
  delete m.reaction; delete m.reactionBy;
}
function msgReactions(m) {
  foldLegacyReaction(m);
  if (!m.reactions || typeof m.reactions !== 'object' || Array.isArray(m.reactions)) m.reactions = {};
  return m.reactions;
}
// ---------- v3.7: Number + OTP login (Telegram bot se, free) ----------
// Asli SMS OTP par paisa lagta hai, isliye OTP @gramchora_bot se jata hai.
// Baccha ek baar bot me apna number share karke link karta hai
// (db.tgPhones[phone] = chatId), fir har login ka OTP Telegram par aata hai.
function normPhone(p) {
  let d = String(p || '').replace(/\D/g, '');
  if (d.length === 12 && d.indexOf('91') === 0) d = d.slice(2);
  if (d.length === 11 && d.charAt(0) === '0') d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : '';
}
function otpHash(phone, code, salt) { return salt ? hash('otp:' + salt + ':' + phone + ':' + code) : hash('otp:' + phone + ':' + code); }
function emailOtpHash(email, code, salt) { return salt ? hash('eotp:' + salt + ':' + email + ':' + code) : hash('eotp:' + email + ':' + code); }
// v3.8: OTP ab 4 ank ka hai (email / Telegram / SMS — sab par).
// 4-digit kamzor hota hai, isliye sakhti: 5 min expiry, 3 galat par OTP
// invalid + 60 sec tak naya OTP nahi, aur 10 minute me max 3 OTP.
function makeOtpRec(store, key, hashFn) {
  const code = String(crypto.randomInt(1000, 10000)); // v4.3.2: Math.random nahi, crypto random
  const salt = crypto.randomBytes(8).toString('hex'); // har OTP ka alag salt
  const prev = store[key] || {};
  const now = Date.now();
  const win = (now - (prev.winStart || 0) < 10 * 60 * 1000) ? prev : { winStart: now, count: 0 };
  store[key] = { hash: hashFn(key, code, salt), salt, exp: now + 5 * 60 * 1000, tries: 0, sentAt: now, count: (win.count || 0) + 1, winStart: win.winStart || now, cooldownUntil: prev.cooldownUntil || 0 };
  return code;
}
function makeOtp(phone) {
  db.otps = db.otps || {};
  return makeOtpRec(db.otps, phone, otpHash);
}
function makeEmailOtp(email) {
  db.otpsEmail = db.otpsEmail || {};
  return makeOtpRec(db.otpsEmail, email, emailOtpHash);
}
function otpRecRateOk(o) {
  if (!o) return true;
  const now = Date.now();
  if ((o.cooldownUntil || 0) > now) return false; // 3 galat ke baad 60s ki rok
  if (now - (o.winStart || 0) >= 10 * 60 * 1000) return true;
  return (o.count || 0) < 3;
}
function otpRateOk(phone) { return otpRecRateOk((db.otps || {})[phone]); }
function emailOtpRateOk(email) { return otpRecRateOk((db.otpsEmail || {})[email]); }
// OTP record ko khatam karo par rate-limit count/cooldown bana rahe.
// lock=true (3 galat tries) par 60 sec ka cooldown lagta hai.
function killOtpRec(store, key, lock) {
  const o = store[key] || {};
  store[key] = { hash: '', exp: 0, tries: 0, sentAt: o.sentAt || 0, count: o.count || 0, winStart: o.winStart || 0, cooldownUntil: lock ? Date.now() + 60 * 1000 : (o.cooldownUntil || 0) };
}
// Ek OTP verify karo. {ok:true} ya {error} deta hai; caller saveDb karega.
function verifyOtpRec(store, key, code, hashFn) {
  const o = store[key];
  if (!o || !o.hash) return { error: 'OTP nahi mila — pehle OTP mangao' };
  if (Date.now() > (o.exp || 0)) { killOtpRec(store, key, false); return { error: 'OTP expire ho gaya — naya mangao' }; }
  if ((o.tries || 0) >= 3) { killOtpRec(store, key, true); return { error: 'OTP band ho gaya — 1 minute baad naya mangao' }; }
  if (hashFn(key, code, o.salt || '') !== o.hash) {
    o.tries = (o.tries || 0) + 1;
    const left = 3 - o.tries;
    if (left <= 0) { killOtpRec(store, key, true); return { error: 'OTP band ho gaya — 1 minute baad naya mangao' }; }
    return { error: 'galat OTP — ' + left + ' mauka bacha hai' };
  }
  killOtpRec(store, key, false);
  return { ok: true };
}
async function sendOtpToChat(phone, chatId) {
  const code = makeOtp(phone);
  await saveDb();
  if (TG_ON) {
    await tgCall('sendMessage', { chat_id: chatId, text: 'GramWasi OTP: ' + code + ' — 5 minute ke liye hai. Kisi ko mat batao.' });
  }
  return code;
}
// v3.8: Email OTP bhejo (Brevo/Resend/SMTP — sendMail ke through).
async function sendOtpEmail(email, code) {
  const html = '<div style="font-family:Arial,sans-serif;text-align:center;padding:24px">'
    + '<h2 style="color:#111">GramWasi Test App</h2>'
    + '<p style="color:#444">Tumhara login OTP hai:</p>'
    + '<div style="font-size:42px;font-weight:900;letter-spacing:10px;color:#0095f6;margin:12px 0">' + code + '</div>'
    + '<p style="color:#444">Ye OTP <b>5 minute</b> ke liye hai. Kisi ko mat batao.</p>'
    + '<p style="color:#888;font-size:12px">Agar tumne OTP nahi manga to is email ko ignore karo.</p></div>';
  const text = 'GramWasi Test App\n\nTumhara login OTP hai: ' + code + '\n\nYe OTP 5 minute ke liye hai. Kisi ko mat batao.';
  return await sendMail(email, 'GramWasi OTP: ' + code, text, html);
}
// v3.8: SMS-ready hook (Fast2SMS). Key env me ho tabhi SMS jayega, warna
// false — caller Telegram fallback chalata hai. Env: FAST2SMS_API_KEY,
// FAST2SMS_SENDER_ID + FAST2SMS_TEMPLATE_ID (DLT route ke liye, optional).
async function sendSmsOtp(phone, code) {
  const key = process.env.FAST2SMS_API_KEY || '';
  if (!key) return false;
  try {
    const payload = (process.env.FAST2SMS_TEMPLATE_ID && process.env.FAST2SMS_SENDER_ID)
      ? { route: 'dlt', sender_id: process.env.FAST2SMS_SENDER_ID, message: process.env.FAST2SMS_TEMPLATE_ID, variables_values: code, numbers: phone }
      : { route: 'otp', variables_values: code, numbers: phone };
    return await mailApi(process.env.FAST2SMS_API_URL || 'https://www.fast2sms.com/dev/bulkV2',
      { authorization: key }, payload);
  } catch (e) { return false; }
}
function loginResponse(u) {
  // v4.3.2: login par session token milta hai; user apna email khud dekh sakta hai (pubSelf)
  return { user: pubSelf(u), token: issueUserToken(u),
    acceptedChats: Array.isArray(u.acceptedChats) ? u.acceptedChats : [],
    blockedUsers: Array.isArray(u.blockedUsers) ? u.blockedUsers : [],
    note: typeof u.note === 'string' ? u.note : '', noteAt: typeof u.noteAt === 'number' ? u.noteAt : 0 };
}
function initialAvatar(name) {
  const ch = (String(name || 'G').trim().charAt(0) || 'G').toUpperCase();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="150" height="150"><rect width="150" height="150" fill="#0095f6"/><text x="75" y="98" font-family="Arial" font-size="72" font-weight="bold" fill="#ffffff" text-anchor="middle">' + ch + '</text></svg>';
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}
// Bot ko private chat me aane wale messages: /start, GW-XXXX link code,
// contact share. Owner channel (TG_CHAT) wale photo import se alag hai.
async function handleTgPrivate(m) {
  const chatId = m.chat && m.chat.id;
  if (!chatId || (m.from && m.from.is_bot)) return;
  db.tgPhones = db.tgPhones || {};
  db.pendingLinks = db.pendingLinks || {};
  const text = String(m.text || '').trim();
  const contactBtn = { keyboard: [[{ text: '📱 Mera number share karo', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true };
  // 1) Contact share = number link
  if (m.contact && m.contact.phone_number) {
    if (m.contact.user_id && m.from && m.contact.user_id !== m.from.id) {
      await tgCall('sendMessage', { chat_id: chatId, text: 'Apna khud ka number share karo — neeche wale button se.' });
      return;
    }
    const phone = normPhone(m.contact.phone_number);
    if (!phone) { await tgCall('sendMessage', { chat_id: chatId, text: 'Number samajh nahi aaya. 10 digit wala Indian number share karo.' }); return; }
    db.tgPhones[phone] = chatId;
    let pl = null;
    for (const code of Object.keys(db.pendingLinks)) {
      const x = db.pendingLinks[code];
      if (x && (String(x.chatId) === String(chatId) || x.phone === phone)) { pl = x; break; }
    }
    await tgCall('sendMessage', { chat_id: chatId, text: '✅ Number link ho gaya! Ab GramWasi app me OTP mangao.', reply_markup: { remove_keyboard: true } });
    if (pl) { pl.phone = phone; pl.chatId = chatId; pl.otpSent = true; await sendOtpToChat(phone, chatId); }
    else await saveDb();
    return;
  }
  // 2) GW-XXXX link code
  const codeMatch = text.toUpperCase().match(/GW-\d{4}/);
  if (codeMatch) {
    const pl = db.pendingLinks[codeMatch[0]];
    if (!pl) {
      await tgCall('sendMessage', { chat_id: chatId, text: 'Ye code sahi nahi hai. App me dikha code bhejo (GW-XXXX).' });
      return;
    }
    pl.chatId = chatId;
    await saveDb();
    await tgCall('sendMessage', { chat_id: chatId, text: 'Namaste! GramWasi OTP ke liye apna number share karo — neeche button dabao.', reply_markup: contactBtn });
    return;
  }
  // 3) /start
  if (text.indexOf('/start') === 0) {
    const linked = Object.keys(db.tgPhones).some(ph => String(db.tgPhones[ph]) === String(chatId));
    if (linked) await tgCall('sendMessage', { chat_id: chatId, text: '✅ Tumhara number link hai. GramWasi app me number dalke OTP mangao, OTP yahi aayega.' });
    else await tgCall('sendMessage', { chat_id: chatId, text: 'Namaste! GramWasi OTP ke liye apna number share karo — neeche button dabao. Fir app me OTP mangana, OTP yahi aayega.', reply_markup: contactBtn });
    return;
  }
}
// ---------- v4.3: Quiz Challenge (1v1, 30 sawal) ----------
// Challenge sirf apni class (+12th me apna stream) ke andar. Creator client
// 30 sawal bhejta hai (sahi jawab samet); server dono ko sawal BINA sahi
// jawab ke deta hai aur submit par khud score karta hai. 30 second tak koi
// accept na kare to computer (bot) random naam se aa jata hai.
// Test hook: GW_BOT_WAIT_MS / GW_BOT_FAST sirf audit ke liye — production
// default 30000ms wait, bot per-question 3-12s, ~65% sahi.
const CH_BOT_WAIT_MS = Number(process.env.GW_BOT_WAIT_MS || 30000) || 30000;
const CH_BOT_FAST = process.env.GW_BOT_FAST === '1';
const CH_BOT_NAMES = ['Rahul Kumar', 'Priya Singh', 'Aman Raj', 'Sneha Kumari', 'Vikash Yadav', 'Pooja Devi', 'Rohit Kumar', 'Anjali Gupta', 'Suraj Kumar', 'Kajal Kumari', 'Deepak Raj', 'Nisha Singh'];
function chStore() { if (!Array.isArray(db.challenges)) db.challenges = []; return db.challenges; }
function chById(id) { return chStore().find(c => String(c.id) === String(id)); }
function chPublicQs(ch) { return ch.questions.map(q => ({ id: q.id, sub: q.sub, q: q.q, opts: q.opts })); }
function chScoreOf(ch, answers) { let s = 0; ch.questions.forEach((q, i) => { if (Number(answers && answers[i]) === q.ans) s++; }); return s; }
function chBotAnswered(ch, now) {
  if (!ch.bot) return 0;
  let t = ch.bot.startedAt, c = 0;
  for (const d of ch.bot.times) { t += d; if (now >= t) c++; else break; }
  return c;
}
function chBotMaterialize(ch) {
  if (!ch.opponent || !ch.opponent.bot || !ch.bot) return false;
  if (ch.results['__bot__']) return false;
  if (chBotAnswered(ch, Date.now()) < ch.questions.length) return false;
  const timeMs = ch.bot.times.reduce((a, b) => a + b, 0);
  ch.results['__bot__'] = { score: chScoreOf(ch, ch.bot.answers), total: ch.questions.length, answers: ch.bot.answers.slice(), timeMs, at: Date.now() };
  return true;
}
function chFinish(ch) {
  if (ch.status === 'done' || !ch.opponent) return false;
  chBotMaterialize(ch);
  const a = ch.results[ch.creator.username];
  const bKey = ch.opponent.bot ? '__bot__' : ch.opponent.username;
  const b = ch.results[bKey];
  if (!a || !b) return false;
  ch.status = 'done'; ch.finishedAt = Date.now();
  ch.winner = a.score > b.score ? ch.creator.username : (b.score > a.score ? bKey : (a.timeMs < b.timeMs ? ch.creator.username : (b.timeMs < a.timeMs ? bKey : 'draw')));
  return true;
}
function chMaybeBot(ch) {
  if (ch.status !== 'open') return false;
  if (Date.now() - ch.createdAt < CH_BOT_WAIT_MS) return false;
  const name = CH_BOT_NAMES[Math.floor(Math.random() * CH_BOT_NAMES.length)];
  ch.opponent = { username: '__bot__', name, bot: true };
  ch.status = 'active'; ch.acceptedAt = Date.now();
  ch.bot = {
    startedAt: Date.now(),
    answers: ch.questions.map(q => {
      if (Math.random() < 0.65) return q.ans;
      const wrong = q.opts.map((_, i) => i).filter(i => i !== q.ans);
      return wrong[Math.floor(Math.random() * wrong.length)];
    }),
    times: ch.questions.map(() => CH_BOT_FAST ? 80 + Math.floor(Math.random() * 170) : 3000 + Math.floor(Math.random() * 9000))
  };
  return true;
}
function chSweep() {
  let changed = false;
  chStore().forEach(ch => { if (chMaybeBot(ch)) changed = true; if (chFinish(ch)) changed = true; });
  return changed;
}
function chStateFor(ch, username) {
  const isCreator = username === ch.creator.username;
  const isOpp = ch.opponent && !ch.opponent.bot && username === ch.opponent.username;
  const meKey = isCreator ? ch.creator.username : (isOpp ? ch.opponent.username : null);
  const oppKey = isCreator ? (ch.opponent ? (ch.opponent.bot ? '__bot__' : ch.opponent.username) : null) : ch.creator.username;
  const myRes = meKey ? (ch.results[meKey] || null) : null;
  const oppRes = oppKey ? (ch.results[oppKey] || null) : null;
  let oppAnswered = 0;
  if (ch.opponent && ch.opponent.bot && isCreator) oppAnswered = chBotAnswered(ch, Date.now());
  else if (oppKey && ch.progress && ch.progress[oppKey] != null) oppAnswered = ch.progress[oppKey];
  if (oppRes) oppAnswered = ch.questions.length;
  const out = {
    ok: true, id: ch.id, status: ch.status, cls: ch.cls, stream: ch.stream || '',
    total: ch.questions.length, createdAt: ch.createdAt, acceptedAt: ch.acceptedAt || 0, botWaitMs: CH_BOT_WAIT_MS,
    creator: { username: ch.creator.username, name: ch.creator.name },
    opponent: ch.opponent ? { username: ch.opponent.username, name: ch.opponent.name, bot: !!ch.opponent.bot } : null,
    isCreator, oppAnswered,
    myAnswered: myRes ? ch.questions.length : ((meKey && ch.progress && ch.progress[meKey]) || 0),
    myScore: myRes ? myRes.score : null,
    oppScore: (ch.status === 'done' && oppRes) ? oppRes.score : null,
    winner: ch.status === 'done' ? ch.winner : null,
    myTimeMs: myRes ? myRes.timeMs : null,
    oppTimeMs: (ch.status === 'done' && oppRes) ? oppRes.timeMs : null
  };
  if (meKey && (ch.status === 'active' || ch.status === 'done')) out.questions = chPublicQs(ch);
  if (ch.status === 'done' && meKey) {
    out.review = ch.questions.map((q, i) => ({
      id: q.id, sub: q.sub, q: q.q, opts: q.opts, ans: q.ans, sol: q.sol || '',
      my: myRes ? myRes.answers[i] : -1, opp: oppRes ? oppRes.answers[i] : -1
    }));
  }
  return out;
}

// ---------- v3.7: Leaderboard (1000 baccho ke beech rank) ----------
function leaderboardFor(test, limit) {
  const best = (db.testBest && db.testBest[test]) || {};
  const rows = Object.keys(best).map(un => {
    const b = best[un] || {};
    const u = byName(un);
    return { username: un, name: (u && u.name) || un, score: b.score || 0, total: b.total || 0, pct: b.pct || 0, at: b.at || 0 };
  });
  rows.sort((a, b) => (b.pct - a.pct) || (b.score - a.score) || (a.at - b.at));
  const top = rows.slice(0, limit || 10).map((r, i) => {
    let rank = i + 1;
    if (i > 0 && rows[i - 1].pct === r.pct && rows[i - 1].score === r.score) rank = rows[i - 1]._rank || i;
    r._rank = rank;
    return { username: r.username, name: r.name, score: r.score, total: r.total, pct: r.pct, rank };
  });
  return { top, totalStudents: rows.length, rows };
}
// ---------- v3.8: Scheduled Live Test (prize wala, koi payment nahi) ----------
const LIVE_CLASS_KEYS = ['deled', 'class10', '12th-science', '12th-arts', '12th-commerce'];
function liveClsOf(v) { return LIVE_CLASS_KEYS.includes(v) ? v : 'deled'; }
function normalizePrizes(p) {
  const src = (p && typeof p === 'object') ? p : {};
  const one = (v) => typeof v === 'string' ? v.trim().slice(0, 80) : '';
  return { first: one(src.first), second: one(src.second), third: one(src.third) };
}
function prizeForRank(prizes, rank) {
  if (!prizes) return '';
  return rank === 1 ? (prizes.first || '') : (rank === 2 ? (prizes.second || '') : (rank === 3 ? (prizes.third || '') : ''));
}
function normalizeLiveQuestions(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const it of arr.slice(0, 200)) {
    if (!it || typeof it !== 'object') continue;
    const q = typeof it.q === 'string' ? it.q.trim() : '';
    const opts = Array.isArray(it.opts) ? it.opts.map(o => String(o).trim()) : [];
    let ans = Number(it.ans);
    if (typeof it.ans === 'string' && /^[A-Da-d]$/.test(it.ans.trim())) ans = it.ans.trim().toUpperCase().charCodeAt(0) - 65;
    if (!q || opts.length !== 4 || opts.some(o => !o) || !(ans >= 0 && ans <= 3)) continue;
    out.push({ q, opts, ans, sol: typeof it.sol === 'string' ? it.sol.trim().slice(0, 500) : '', chapter: typeof it.chapter === 'string' ? it.chapter.trim().slice(0, 80) : '' });
  }
  return out;
}
function normalizeLiveTestRec(t) {
  if (!t || typeof t !== 'object' || !t.id) return null;
  const startsAt = Number(t.startsAt), endsAt = Number(t.endsAt);
  if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || endsAt <= startsAt) return null;
  return { id: String(t.id), classKey: liveClsOf(t.classKey), title: (typeof t.title === 'string' && t.title.trim()) ? t.title.trim().slice(0, 80) : 'Live Test',
    prizes: normalizePrizes(t.prizes), startsAt, endsAt, questions: normalizeLiveQuestions(t.questions), createdAt: Number(t.createdAt) || startsAt };
}
function liveStateOf(t, now) {
  if (now < t.startsAt) return 'upcoming';
  if (now <= t.endsAt) return 'live';
  return 'ended';
}
function currentLiveTest(cls) {
  const c = liveClsOf(cls);
  const now = Date.now();
  const list = (db.liveTests || []).filter(t => t.classKey === c);
  if (!list.length) return { test: null, state: 'none', now };
  const live = list.filter(t => liveStateOf(t, now) === 'live').sort((a, b) => a.endsAt - b.endsAt)[0];
  if (live) return { test: live, state: 'live', now };
  const up = list.filter(t => liveStateOf(t, now) === 'upcoming').sort((a, b) => a.startsAt - b.startsAt)[0];
  if (up) return { test: up, state: 'upcoming', now };
  const ended = list.slice().sort((a, b) => b.endsAt - a.endsAt)[0];
  return { test: ended, state: 'ended', now };
}
function liveRankList(liveId) {
  const res = (db.liveResults && db.liveResults[liveId]) || {};
  const rows = Object.keys(res).map(un => {
    const r = res[un] || {};
    const u = byName(un);
    return { username: un, name: (u && u.name) || un, phone: (u && u.phone) || '', email: (u && u.email) || '',
      score: r.score || 0, total: r.total || 0, at: r.at || 0, answers: Array.isArray(r.answers) ? r.answers : [] };
  });
  // Rank: zyada sahi upar; tie par pehle submit karne wala upar
  rows.sort((a, b) => (b.score - a.score) || (a.at - b.at) || (a.username < b.username ? -1 : 1));
  rows.forEach((r, i) => { r.rank = i + 1; });
  return rows;
}
// Live Test tick tiers (6 din): 100% = TOP (full blue), 1st = sky blue, 2nd = yellow, 3rd = black.
// Tier priority: top > r1 > r2 > r3. Bahar hone par tick wapas nahi lete (upgrade hi hota hai).
const LIVE_TICK_PRIORITY = { top: 4, r1: 3, r2: 2, r3: 1 };
function liveTickTierFor(row) {
  if (row.total > 0 && row.score === row.total) return 'top';
  if (row.rank === 1) return 'r1';
  if (row.rank === 2) return 'r2';
  if (row.rank === 3) return 'r3';
  return null;
}
function applyLiveTicks(liveId) {
  const rows = liveRankList(liveId);
  const until = Date.now() + 6 * 86400000;
  rows.forEach(r => {
    const tier = liveTickTierFor(r);
    r.tier = tier;
    if (!tier) return;
    const u = byName(r.username);
    if (!u) return;
    const cur = (u.liveTick && u.liveTick.until > Date.now()) ? u.liveTick : null;
    const curP = cur ? (LIVE_TICK_PRIORITY[cur.tier] || 0) : 0;
    if (LIVE_TICK_PRIORITY[tier] >= curP) u.liveTick = { tier, until, liveId };
  });
  return rows;
}
function liveReviewFor(t, answers) {
  return t.questions.map((q, i) => ({ q: q.q, opts: q.opts, ans: q.ans, sol: q.sol || '', sel: (answers && typeof answers[i] === 'number') ? answers[i] : -1, ok: !!answers && answers[i] === q.ans }));
}
function livePublic(cls, username) {
  const { test: t, state, now } = currentLiveTest(cls);
  if (!t) return { ok: true, state: 'none', cls: liveClsOf(cls), serverNow: now };
  const rows = liveRankList(t.id);
  const top3 = rows.slice(0, 3).map(r => ({ rank: r.rank, username: r.username, name: r.name, score: r.score, total: r.total, prize: prizeForRank(t.prizes, r.rank), tier: liveTickTierFor(r) }));
  let myResult = null, review;
  const u = username ? byName(username) : null;
  if (u) {
    const me = rows.find(r => r.username === u.username);
    if (me) {
      myResult = { score: me.score, total: me.total, at: me.at, rank: me.rank, totalStudents: rows.length, prize: prizeForRank(t.prizes, me.rank), blueTickUntil: (u.testTickUntil && u.testTickUntil > now) ? u.testTickUntil : 0, liveTick: (u.liveTick && u.liveTick.until > now) ? { tier: u.liveTick.tier, until: u.liveTick.until } : null, tier: liveTickTierFor(me) };
      review = liveReviewFor(t, me.answers);
    }
  }
  const out = { ok: true, state, cls: t.classKey, id: t.id, title: t.title, prizes: t.prizes,
    startsAt: t.startsAt, endsAt: t.endsAt, serverNow: now, questionCount: t.questions.length,
    totalStudents: rows.length, top3, myResult };
  if (state === 'live') out.questions = t.questions.map(q => ({ q: q.q, opts: q.opts, chapter: q.chapter || '' })); // ans live me nahi bhejte
  // v4.3.2: jawab-wali review sirf test KHATAM hone par — warna pehle submit
  // karne wala jawab dusro ko bata sakta tha (prize test hai)
  if (review && state === 'ended') out.review = review;
  return out;
}
function rankOfStudent(test, username) {
  const lb = leaderboardFor(test, 100000);
  const me = lb.rows.find(r => r.username === username);
  if (!me) return { rank: 0, totalStudents: lb.totalStudents, top3: lb.top.slice(0, 3) };
  const better = lb.rows.filter(r => r.pct > me.pct || (r.pct === me.pct && r.score > me.score)).length;
  return { rank: better + 1, totalStudents: lb.totalStudents, top3: lb.top.slice(0, 3) };
}

// Telegram group (Rovenox) me Sagar jo photo dalta hai, wo GramWasi feed me
// apne aap aa jaye — getUpdates se (bot ke apne messages skip). 20s throttle.
// v3.7: private chat messages OTP link ke liye bhi yahi se handle hote hain;
// OTP endpoints force=true se 3s throttle par turant poll kar lete hain.
let tgBotId = null;
async function maybeImportTgPhotos(force) {
  if (!TG_ON) return;
  const now = Date.now();
  if (now - (db.tgLastCheck || 0) < (force ? 3000 : 20000)) return;
  db.tgLastCheck = now;
  try {
    if (tgBotId === null) { const me = await tgCall('getMe', {}); tgBotId = me && me.result ? me.result.id : 0; }
    const upd = await tgCall('getUpdates', { offset: db.tgOffset || 0, timeout: 0, allowed_updates: ['message'] });
    const list = (upd && upd.result) || [];
    let changed = false;
    for (const u of list) {
      db.tgOffset = Math.max(db.tgOffset || 0, (u.update_id || 0) + 1);
      const m = u.message;
      if (!m) continue;
      if (String(m.chat && m.chat.id) !== String(TG_CHAT)) {
        // Private chat = OTP link flow (channel photo flow se alag)
        if (m.chat && m.chat.type === 'private') { try { await handleTgPrivate(m); } catch (e) {} changed = true; }
        continue;
      }
      if (!m.photo || !m.photo.length) continue;
      if (m.from && m.from.is_bot) continue;
      if (db.posts.some(p => p.tgMsgId === m.message_id)) continue;
      const ph = m.photo[m.photo.length - 1];
      db.posts.unshift({ id: db.seq++, username: GW_OWNER, image: '', telegramFileId: ph.file_id, tgKind: 'photo', caption: m.caption || '', createdAt: (m.date || 0) * 1000 || Date.now(), likedBy: [], baseLikes: 0, comments: [], tgMsgId: m.message_id, imported: true });
      changed = true;
    }
    if (changed || list.length) await saveDb();
  } catch (e) { /* Telegram fail ho to feed normal chalti rahegi */ }
}
function serializePost(post, slim) {
  migratePost(post);
  const pun = post.username || post.user || '';
  const out = { ...post, username: pun, likes: (post.baseLikes || 0) + post.likedBy.length,
    likedBy: post.likedBy.slice(), user: pun, author: pub(byName(pun)) };
  if (post.tgKind === 'video' && post.telegramFileId) out.video = '/api/media?postId=' + post.id;
  else if (!out.image && post.telegramFileId) out.image = '/api/media?postId=' + post.id;
  if (slim) {
    // LIST payload halka rakho (v1.9): inline data-URL media (photo ho ya
    // video) list me KABHI mat bhejo — wahi media /api/media?postId= se
    // serve hota hai. Stored record bilkul nahi badalta aur single-post
    // response bhi nahi; sirf list wala rasta slim hai. Ek hi 700KB+ ki
    // data-URL slow net par poori list response katwa deti thi — profile
    // par 0/0/0 + khali grid ki bachi hui jad yahi thi (live par sirf ek
    // post ki image hi ~766KB thi, baaki saari list ~30KB).
    const isData = (s) => typeof s === 'string' && s.indexOf('data:') === 0;
    if (isData(out.image)) out.image = '/api/media?postId=' + post.id;
    if (isData(out.video)) out.video = '/api/media?postId=' + post.id;
    if (isData(out.src)) out.src = '/api/media?postId=' + post.id;
  }
  return out;
}
// Seeded popular reels: Reels tab khali na lage isliye Google ke sample bucket
// ke openly-usable videos. Shape app ke video post jaisi hi hai (video:true +
// src me video URL + image me poster). id "pop*" prefix se app inhe asli user
// reels ke BAAD rakhta hai; createdAt jaan-boojh kar purana hai taaki asli
// reels hamesha naye/upar rahen.
const GTV_SAMPLE = 'https://storage.googleapis.com/gtv-videos-bucket/sample/';
const POP_REEL_DEFS = [
  { id: 'pop1', username: 'aarav_sharma', file: 'ForBiggerBlazes.mp4', img: 'img/p1.jpg', baseLikes: 45200, caption: 'Popular reel 🔥 Full masti mode on #reels' },
  { id: 'pop2', username: 'priya_singh', file: 'ForBiggerEscapes.mp4', img: 'img/p2.jpg', baseLikes: 38400, caption: 'Popular reel 🔥 Chhuttiyon ka plan ban gaya ✈️ #travel' },
  { id: 'pop3', username: 'rohit_kumar', file: 'ForBiggerFun.mp4', img: 'img/p3.jpg', baseLikes: 27150, caption: 'Popular reel 🔥 Ye dekh ke hasna pakka hai 😂' },
  { id: 'pop4', username: 'demo', file: 'ForBiggerJoyrides.mp4', img: 'img/p4.jpg', baseLikes: 19800, caption: 'Popular reel 🔥 Ride wala din 🏍️ #bikelife' },
  { id: 'pop5', username: 'aarav_sharma', file: 'ForBiggerMeltdowns.mp4', img: 'img/p5.jpg', baseLikes: 15300, caption: 'Popular reel 🔥 Jab plan bigad jaye to aisa hota hai 😭😂' },
  { id: 'pop6', username: 'priya_singh', file: 'Sintel.mp4', img: 'img/p6.jpg', baseLikes: 12750, caption: 'Popular reel 🔥 Sintel — dil chhu lene wali kahani 🎬' },
  { id: 'pop7', username: 'rohit_kumar', file: 'BigBuckBunny.mp4', img: 'img/p7.jpg', baseLikes: 9800, caption: 'Popular reel 🔥 Big Buck Bunny — sabki pasand 🐰' },
  { id: 'pop8', username: 'demo', file: 'ElephantsDream.mp4', img: 'img/p8.jpg', baseLikes: 2350, caption: 'Popular reel 🔥 Elephants Dream — sapno ki duniya 🐘' }
];
function ensureSeedReels(d) {
  if (!d || !Array.isArray(d.posts)) return;
  const have = new Set(d.posts.map(x => String(x.id)));
  const missing = [];
  POP_REEL_DEFS.forEach((r, i) => {
    if (have.has(r.id)) return;
    missing.push({ id: r.id, username: r.username, image: r.img, video: true,
      src: GTV_SAMPLE + r.file, caption: r.caption, likedBy: [], baseLikes: r.baseLikes,
      comments: [], createdAt: 1759000000000 - i * 86400000 });
  });
  // Shuru me jodo (sabse purane) — GET /api/posts reverse order me deta hai,
  // isliye ye hamesha asli posts ke baad aayenge.
  if (missing.length) d.posts = missing.concat(d.posts);
}
function fileLoad() {
  try {
    const d = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return (d && Array.isArray(d.users)) ? d : null;
  } catch (e) { return null; }
}
function fileSave() { try { fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 1)); } catch (e) { /* data write fail ho to request crash nahi hona chahiye */ } }
function sbSignal() { try { return AbortSignal.timeout(10000); } catch (e) { return undefined; } }
async function sbLoad() {
  const r = await fetch(SUPABASE_URL + '/rest/v1/app_state?id=eq.1&select=data', {
    headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY }, signal: sbSignal() });
  if (!r.ok) throw new Error('Supabase load HTTP ' + r.status);
  const rows = await r.json();
  if (Array.isArray(rows) && rows.length === 0) return null; // row hi nahi — sirf pehli boot par hota hai
  if (Array.isArray(rows) && rows[0] && rows[0].data && Array.isArray(rows[0].data.users)) return rows[0].data;
  throw new Error('Supabase load: unexpected response shape');
}
async function sbSave() {
  const headers = { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY, 'Content-Type': 'application/json' };
  const r = await fetch(SUPABASE_URL + '/rest/v1/app_state?id=eq.1', {
    method: 'PATCH', headers: { ...headers, Prefer: 'return=minimal,count=exact' },
    body: JSON.stringify({ data: db }), signal: sbSignal() });
  if (!r.ok) throw new Error('Supabase save HTTP ' + r.status);
  let affected = null;
  const cr = r.headers.get('content-range');
  if (cr && cr.indexOf('/') >= 0) { const n = parseInt(cr.split('/')[1], 10); if (!isNaN(n)) affected = n; }
  if (affected > 0) { sbHasRow = true; return; }
  if (affected === null && sbHasRow) return; // header na mile, par row pehle se pakki hai — PATCH par bharosa
  // Row hi nahi hai (PATCH ne kuch affect nahi kiya) — upsert se bana do
  const ins = await fetch(SUPABASE_URL + '/rest/v1/app_state', {
    method: 'POST', headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ id: 1, data: db }), signal: sbSignal() });
  if (!ins.ok) throw new Error('Supabase insert HTTP ' + ins.status);
  sbHasRow = true;
}
async function loadDb(force) {
  if (dbLoading) return dbLoading;
  if (dbReady && !force) return;
  dbLoading = (async () => {
    try {
      if (SUPABASE_ON) {
        const data = await sbLoad();
        if (data) { db = normalizeDb(data); sbHasRow = true; dbLoadOk = true; }
        else {
          // Row sach me maujud nahi (sirf bilkul nayi pehli boot) — tab hi
          // seed banao. dbLoadOk yahin true hoga kyunki khali jagah par
          // likhna surakshit hai; maujud data ko ye raasta kabhi nahi chhuta.
          db = seedData(); dbLoadOk = true; await sbSave();
        }
      } else {
        const data = fileLoad();
        if (data) db = normalizeDb(data);
        else { db = seedData(); fileSave(); }
      }
      dbHasData = true;
      lastLoadAt = Date.now();
    } catch (e) {
      // Storage fail ho jaye to request crash nahi hona chahiye. Supabase mode
      // me fail ka matlab hai ye instance ANDHA hai: khali DB se jawab do,
      // par saveDb ka guard (dbLoadOk=false) iski koi bhi save rok dega —
      // asli data kabhi overwrite nahi hoga. File mode me seed chalega.
      console.warn('[storage] load fail, in-memory DB se continue:', (e && e.message) || e);
      if (!dbHasData) { db = SUPABASE_ON ? { users: [], posts: [], messages: [], stories: [], notifications: [], reports: [], seq: 1 } : seedData(); dbHasData = true; }
    } finally { dbReady = true; dbLoading = null; }
  })();
  return dbLoading;
}
function ensureDb() { return loadDb(false); }
// Read endpoints par taza data: dusre instance ne kuch likha ho to wo bhi dikhe
// (chat polling, user search jaise cases ke liye). 4 second se purani load ho
// tabhi refresh; apna save chal raha ho to refresh skip (purana data na aaye).
async function refreshIfStale(p, method) {
  if (!SUPABASE_ON || method !== 'GET') return;
  if (p !== '/api/users' && p !== '/api/chat' && p !== '/api/chat/unread' && p !== '/api/chat/inbox' && p !== '/api/notifications' && p !== '/api/posts' && p !== '/api/stories' && p !== '/api/telegram/discover' && p !== '/api/call/signals' && p !== '/api/yt/likes') return;
  if (pendingSaves > 0) return;
  if (Date.now() - lastLoadAt > 4000) await loadDb(true);
}
// Mutation (koi bhi POST) se pehle taza data: kai warm serverless instances
// apna-apna in-memory snapshot rakhte hain. Read refresh se kaam nahi chalta —
// mutation purane snapshot par chale to (a) verify-email jaisi request
// "pending not found" fail ho sakti hai kyunki signup kisi AUR instance par
// hua tha, aur (b) is instance ka save doosre instance ke naye data ko
// overwrite (clobber) kar sakta hai. Isliye har POST handler se pehle:
//  - Supabase mode: last successful load 1500ms se purani ho tabhi reload
//    (refreshIfStale wali hi machinery — loadDb(true) + lastLoadAt).
//  - File mode: hamesha reload (sasta hai, single instance hai). Yahan
//    loadDb(true) NAHI bulate: file mode me loadDb ka async IIFE bina kisi
//    await ke synchronously khatam ho jata hai, to uske finally wala
//    "dbLoading = null" assignment se pehle chal jata hai aur dbLoading
//    hamesha ke liye ek settled promise par atka rehta hai — aage ke saare
//    loadDb() calls bina reload kiye wahi purana promise lauta dete hain
//    (no-op). Isliye file branch fileLoad()/normalizeDb() se seedha padhta
//    hai; file na mile ya corrupt ho to in-memory copy hi rehti hai
//    (seed se reset kabhi nahi).
// Apna save chal raha ho (pendingSaves > 0) to refresh skip — warna beech me
// purana stored snapshot aakar in-flight mutation ko revert kar dega.
// Reload fail ho jaye to request crash NAHI hona chahiye: in-memory copy se
// continue karo, sirf warning log karo (loadDb khud bhi throw nahi karta,
// ye try/catch extra suraksha hai).
async function refreshBeforeMutation() {
  try {
    if (pendingSaves > 0) return;
    if (SUPABASE_ON) {
      if (Date.now() - lastLoadAt > 1500) await loadDb(true);
    } else {
      const data = fileLoad();
      if (data) { db = normalizeDb(data); dbHasData = true; lastLoadAt = Date.now(); }
    }
  } catch (e) {
    console.warn('[storage] mutation refresh fail, in-memory DB se continue:', (e && e.message) || e);
  }
}
async function saveDb() {
  if (!SUPABASE_ON) { fileSave(); return; }
  if (!dbLoadOk) { console.warn('[storage] save roka gaya — is instance ne asli data load hi nahi kiya (blind save se data ud sakta hai)'); return; }
  pendingSaves++;
  try { await sbSave(); lastLoadAt = Date.now(); }
  catch (e) { console.warn('[storage] save fail:', (e && e.message) || e); }
  finally { pendingSaves--; }
}
function hash(p) { return crypto.createHash('sha256').update('gw:' + p).digest('hex'); }
// v4.0: user password sha256 + per-user salt (plain kabhi nahi). Purane
// accounts (bina salt wale) legacy hash se check hote hain.
function userHashPw(pw, salt) { return crypto.createHash('sha256').update(salt + ':' + pw).digest('hex'); } // legacy (purane accounts ke verify ke liye)
// v4.3.2: majboot password hashing — scrypt (Deno/Node dono me chalta hai),
// na chale to PBKDF2-210k. Format prefix se pata chalta hai kaun sa hai.
function tsEq(a, b) { a = String(a || ''); b = String(b || ''); if (a.length !== b.length) return false; try { return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b)); } catch (e) { return a === b; } }
function pwHashStrong(pw, salt) {
  try { return 's2$' + crypto.scryptSync(String(pw), salt, 32, { N: 16384, r: 8, p: 1 }).toString('hex'); }
  catch (e) { return 'p2$' + crypto.pbkdf2Sync(String(pw), salt, 210000, 32, 'sha256').toString('hex'); }
}
function pwVerifyStrong(pw, salt, stored) {
  if (!stored) return false;
  if (stored.indexOf('s2$') === 0) { try { return tsEq(crypto.scryptSync(String(pw), salt, 32, { N: 16384, r: 8, p: 1 }).toString('hex'), stored.slice(3)); } catch (e) { return false; } }
  if (stored.indexOf('p2$') === 0) { try { return tsEq(crypto.pbkdf2Sync(String(pw), salt, 210000, 32, 'sha256').toString('hex'), stored.slice(3)); } catch (e) { return false; } }
  return false;
}
function pwIsStrong(stored) { return !!stored && (stored.indexOf('s2$') === 0 || stored.indexOf('p2$') === 0); }
function setUserPassword(u, pw) { u.passwordSalt = crypto.randomBytes(16).toString('hex'); u.passwordHash = pwHashStrong(String(pw || ''), u.passwordSalt); }
function checkUserPassword(u, pw) {
  if (!u) return false;
  pw = String(pw || '');
  if (u.passwordSalt) {
    if (pwIsStrong(u.passwordHash)) return pwVerifyStrong(pw, u.passwordSalt, u.passwordHash);
    return tsEq(userHashPw(pw, u.passwordSalt), u.passwordHash); // purana salted-sha256
  }
  return tsEq(hash(pw), u.passwordHash); // sabse purana unsalted
}
// Sahi login par purana kamzor hash naye majboot hash se badal do (user ko pata bhi nahi chalega)
function maybeRehashUser(u, pw) { if (u && !pwIsStrong(u.passwordHash)) setUserPassword(u, pw); }
// ===== Admin Panel login (ID + password) =====
function adminHashPw(pw, salt) { return crypto.createHash('sha256').update(salt + ':' + pw).digest('hex'); } // legacy verify ke liye
// v4.3.2: admin token DB me HASH bankar rehta hai (DB leak ho to token nahi milega).
// Purane plain tokens ek baar chalenge aur login par hash wale ban jayenge.
function adminTokenKey(tok) { return crypto.createHash('sha256').update('atok:' + tok).digest('hex'); }
function adminTokenValid(tok) {
  if (!tok || typeof tok !== 'string') return false;
  const store = db.adminTokens || {};
  const t = store[adminTokenKey(tok)] || store[tok];
  return !!(t && t.exp > Date.now());
}
function pruneAdminTokens() {
  db.adminTokens = db.adminTokens || {};
  const now = Date.now();
  for (const k of Object.keys(db.adminTokens)) if (!db.adminTokens[k] || db.adminTokens[k].exp <= now) delete db.adminTokens[k];
}
function issueAdminToken() {
  pruneAdminTokens();
  const tok = crypto.randomBytes(32).toString('hex');
  db.adminTokens[adminTokenKey(tok)] = { exp: Date.now() + 7 * 24 * 3600 * 1000, at: Date.now() };
  return tok;
}
function setAdminPassword(pw) {
  db.adminSalt = crypto.randomBytes(16).toString('hex');
  db.adminPassHash = pwHashStrong(String(pw || ''), db.adminSalt);
}
function checkAdminPassword(pw) {
  if (!db.adminPassHash || !db.adminSalt) return false;
  if (pwIsStrong(db.adminPassHash)) return pwVerifyStrong(String(pw || ''), db.adminSalt, db.adminPassHash);
  return tsEq(adminHashPw(String(pw || ''), db.adminSalt), db.adminPassHash);
}
// Real email sending needs a FREE mail service (koi paisa nahi lagta). Teen me se
// koi ek env me set karo:
//   1) RESEND_API_KEY  — resend.com free account ki API key (sabse asaan)
//   2) BREVO_API_KEY   — brevo.com free account ki API key (roz 300 mail free)
//   3) SMTP_URL        — apne Gmail ka App Password: smtp://tum@gmail.com:APP_PASSWORD@smtp.gmail.com:465
// Kuch bhi set na ho to DEMO mode: code API response me wapas milta hai (test ke liye),
// lekin asli mail nahi jata.
const httpsMail = require('https');
const MAIL_CONFIGURED = !!(process.env.RESEND_API_KEY || process.env.BREVO_API_KEY || process.env.SMTP_URL);
// v3.8: mailApi ab pura URL leta hai (http/https dono — local test stub ke
// liye bhi kaam karta hai). Env se URL badla ja sakta hai (BREVO_API_URL /
// RESEND_API_URL / FAST2SMS_API_URL), default asal service ke URL hain.
function mailApi(urlStr, headers, payload) {
  return new Promise(resolve => {
    let u; try { u = new URL(urlStr); } catch (e) { return resolve(false); }
    const lib = u.protocol === 'http:' ? require('http') : httpsMail;
    const data = JSON.stringify(payload);
    const r = lib.request({ host: u.hostname, port: u.port || (u.protocol === 'http:' ? 80 : 443), path: u.pathname + u.search, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers } },
      resp => { let d = ''; resp.on('data', c => d += c); resp.on('end', () => resolve(resp.statusCode >= 200 && resp.statusCode < 300)); });
    r.on('error', () => resolve(false));
    r.write(data); r.end();
  });
}
function smtpSend(urlStr, from, to, subject, text) {
  // Zero-dependency SMTP over implicit TLS (port 465) — Gmail App Password ke liye
  return new Promise(resolve => {
    let u; try { u = new URL(urlStr); } catch (e) { return resolve(false); }
    const tls = require('tls');
    const user = decodeURIComponent(u.username), pass = decodeURIComponent(u.password);
    const sock = tls.connect(Number(u.port || 465), u.hostname, { servername: u.hostname }, () => {});
    const cmds = ['EHLO gramwasi.local', 'AUTH LOGIN', Buffer.from(user).toString('base64'),
      Buffer.from(pass).toString('base64'), 'MAIL FROM:<' + from + '>', 'RCPT TO:<' + to + '>', 'DATA',
      'From: ' + from + '\r\nTo: ' + to + '\r\nSubject: ' + subject + '\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n' + text + '\r\n.', 'QUIT'];
    let step = 0, buf = '';
    sock.setEncoding('utf8');
    sock.on('data', d => {
      buf += d;
      if (!buf.includes('\n')) return;
      buf = '';
      if (step < cmds.length) sock.write(cmds[step++] + '\r\n');
      else { sock.end(); resolve(true); }
    });
    sock.on('error', () => resolve(false));
    setTimeout(() => { try { sock.destroy(); } catch (e) {} resolve(false); }, 15000);
  });
}
async function sendMail(to, subject, text, html) {
  try {
    // v3.8: Brevo pehla rasta (roz 300 free), fir Resend, fir SMTP.
    if (process.env.BREVO_API_KEY) {
      const fromRaw = process.env.MAIL_FROM || '';
      const senderName = fromRaw ? fromRaw.replace(/<[^>]*>/g, '').trim() || 'GramWasi' : 'GramWasi';
      const payload = { sender: { name: senderName, email: process.env.MAIL_FROM_EMAIL || 'no-reply@gramwasi.app' },
        to: [{ email: to }], subject, textContent: text };
      if (html) payload.htmlContent = html;
      return await mailApi(process.env.BREVO_API_URL || 'https://api.brevo.com/v3/smtp/email',
        { 'api-key': process.env.BREVO_API_KEY }, payload);
    }
    if (process.env.RESEND_API_KEY) {
      const payload = { from: process.env.MAIL_FROM || 'GramWasi <onboarding@resend.dev>', to: [to], subject, text };
      if (html) payload.html = html;
      return await mailApi(process.env.RESEND_API_URL || 'https://api.resend.com/emails',
        { Authorization: 'Bearer ' + process.env.RESEND_API_KEY }, payload);
    }
    if (process.env.SMTP_URL) {
      const from = decodeURIComponent(new URL(process.env.SMTP_URL).username);
      return await smtpSend(process.env.SMTP_URL, from, to, subject, text);
    }
  } catch (e) { /* mail fail ho to demo fallback neeche hai */ }
  return false;
}
function avatarOut(u) {
  // Avatar DB me data-URL (badi base64 photo) hai — API me seedha bhejne se
  // /api/users 60KB+ ho jata tha aur slow net par response kat jata tha
  // (profile par 0/0/0 ki asal jad). Ab sirf ek halki URL jati hai.
  // v3.8 FIX (photo dusro ko nahi dikhta tha): URL me avatarVer (photo
  // badalne ka samay) joda hai — photo badalte hi URL badal jati hai, isliye
  // dusre phone ki purani cached photo kabhi nahi dikhegi.
  const av = u && u.avatar;
  if (av && av.indexOf('data:') === 0 && process.env.SUPABASE_URL) {
    return process.env.SUPABASE_URL.replace(/\/+$/, '') + '/functions/v1/api/avatar?u=' + encodeURIComponent(u.username) + '&v=' + (u.avatarVer || u.createdAt || 0);
  }
  return av || '';
}
function noteActive(u) {
  if (!u || !u.noteAt) return false;
  if ((Date.now() - u.noteAt) >= 24 * 3600 * 1000) return false;
  return !!(u.note || u.noteSong || u.noteSticker || u.noteLoc);
}
function pub(u) {
  if (!u) return null;
  return { id: u.id, username: u.username, name: u.name, bio: u.bio, avatar: avatarOut(u),
    publicKey: u.publicKey || null,
    verified: u.verified, blocked: u.blocked,
    lastSeen: typeof u.lastSeen === 'number' ? u.lastSeen : 0,
    crownUntil: typeof u.crownUntil === 'number' ? u.crownUntil : 0,
    testTickUntil: typeof u.testTickUntil === 'number' ? u.testTickUntil : 0,
    permanentTick: !!u.permanentTick,
    liveTick: (u.liveTick && typeof u.liveTick === 'object' && u.liveTick.until > Date.now()) ? { tier: u.liveTick.tier, until: u.liveTick.until, liveId: u.liveTick.liveId || '' } : null,
    note: noteActive(u) ? (u.note || '') : '',
    noteAt: typeof u.noteAt === 'number' ? u.noteAt : 0,
    noteSong: noteActive(u) ? (u.noteSong || '') : '',
    noteSongTitle: noteActive(u) ? (u.noteSongTitle || '') : '',
    noteSongArtist: noteActive(u) ? (u.noteSongArtist || '') : '',
    noteClipStart: noteActive(u) ? (Number(u.noteClipStart) || 0) : 0,
    noteLoc: noteActive(u) ? (u.noteLoc || '') : '',
    noteSticker: noteActive(u) ? (u.noteSticker || '') : '',
    noteAudience: noteActive(u) ? normNoteAudience(u.noteAudience) : 'everyone',
    noteLikeCount: noteActive(u) ? (Array.isArray(u.noteLikes) ? u.noteLikes.length : 0) : 0,
    ownerPower: isOwnerUser(u),
    followers: (u.followers || []).length, following: (u.following || []).length,
    followerList: u.followers || [], followingList: u.following || [] };
}
// v4.3.2: pubSelf — sirf KHUD user ko uske apne login/profile jawab me email
// dikhega. Dusre users ko email kabhi nahi jayega; sagarjha Admin Panel
// (adminUser) se dekh sakta hai.
function pubSelf(u) { const p = pub(u); if (p) { p.email = u.email || ''; p.emailVerified = !!u.emailVerified; } return p; }
// v4.3.1: note audience — default 'everyone' (sabko dikhe). Purana
// 'friends' matlab bhi 'everyone' hai (pehle audience kahin check hi
// nahi hota tha). 'followers' = sirf followers; 'close' = mutuals.
function normNoteAudience(a) { return a === 'followers' ? 'followers' : (a === 'close' ? 'close' : 'everyone'); }
function noteVisibleTo(u, viewerU) {
  if (!u) return false;
  if (viewerU && u.username === viewerU) return true;
  const a = normNoteAudience(u.noteAudience);
  if (a === 'everyone') return true;
  if (!viewerU) return false;
  const fl = u.followers || [];
  if (a === 'followers') return fl.indexOf(viewerU) >= 0;
  const gl = u.following || [];
  return fl.indexOf(viewerU) >= 0 && gl.indexOf(viewerU) >= 0;
}
// pubFor: dusre user ko note tabhi bhejo jab uske liye visible ho —
// warna note ke saare fields khaali (audience asal me kaam kare).
function pubFor(u, viewerU) {
  const p = pub(u);
  if (!p) return p;
  if (!noteVisibleTo(u, viewerU)) {
    p.note = ''; p.noteAt = 0; p.noteSong = ''; p.noteSongTitle = ''; p.noteSongArtist = '';
    p.noteClipStart = 0; p.noteLoc = ''; p.noteSticker = ''; p.noteLikeCount = 0;
  }
  return p;
}
function byName(name) { return db.users.find(u => u.username === String(name || '').toLowerCase()); }
// ===== v4.3.2 SECURITY: session token, rate limit, validation, media sign =====
// User session token: DB me sirf SHA-256 hash rehta hai (asli token sirf
// user ke phone par). 30 din expiry, per user max 5 session.
function userTokenKey(tok) { return crypto.createHash('sha256').update('utok:' + tok).digest('hex'); }
function issueUserToken(u) {
  db.userTokens = db.userTokens || {};
  const now = Date.now();
  const mine = [];
  for (const k of Object.keys(db.userTokens)) {
    const t = db.userTokens[k];
    if (!t || t.exp <= now) delete db.userTokens[k];
    else if (t.u === u.username) mine.push([k, t.at || 0]);
  }
  mine.sort((a, b) => a[1] - b[1]);
  while (mine.length >= 5) delete db.userTokens[mine.shift()[0]];
  const tok = crypto.randomBytes(32).toString('hex');
  db.userTokens[userTokenKey(tok)] = { u: u.username, exp: now + 30 * 24 * 3600 * 1000, at: now };
  return tok;
}
function revokeUserTokens(username) {
  db.userTokens = db.userTokens || {};
  for (const k of Object.keys(db.userTokens)) if (db.userTokens[k] && db.userTokens[k].u === username) delete db.userTokens[k];
}
function authUser(req, body) {
  const tok = (req.headers && req.headers['x-user-token']) || (body && body.token) || '';
  if (!tok || typeof tok !== 'string') return null;
  const t = (db.userTokens || {})[userTokenKey(tok)];
  if (!t || t.exp <= Date.now()) return null;
  const u = byName(t.u);
  if (!u || u.blocked) return null;
  return u;
}
// Token lazmi hai; claimed username token wale se alag ho to 403.
function needAuth(res, req, body, claimed) {
  const u = authUser(req, body);
  if (!u) { send(res, 401, { error: 'Pehle login karo' }); return null; }
  if (claimed !== undefined && claimed !== null && String(claimed).toLowerCase() !== u.username) {
    send(res, 403, { error: 'Ye kaam sirf apne account se hoga' }); return null;
  }
  return u;
}
function needOwner(res, req, body) {
  const u = authUser(req, body);
  if (!u) { send(res, 401, { error: 'Pehle login karo' }); return null; }
  if (!isOwnerUser(u)) { send(res, 403, { error: 'ye power sirf owner account ke paas hai' }); return null; }
  return u;
}
// Rate limit (in-memory; Edge Function instance ke hisaab se — brute force
// rokne ke liye kaafi hai, account lockout iske upar bhi hai)
const rlStore = new Map();
function clientIp(req) {
  const h = req.headers || {};
  return String(h['cf-connecting-ip'] || String(h['x-forwarded-for'] || '').split(',')[0] || (req.socket && req.socket.remoteAddress) || 'x').trim() || 'x';
}
function rateOk(key, max, winMs) {
  const now = Date.now();
  let a = rlStore.get(key);
  if (!a || now - a.start >= winMs) { a = { start: now, n: 0 }; rlStore.set(key, a); }
  a.n++;
  if (rlStore.size > 5000) { for (const entry of rlStore) { if (now - entry[1].start >= winMs) rlStore.delete(entry[0]); } }
  return a.n <= max;
}
function ipRate(res, req, name, max, winMs) {
  if (!rateOk('ip:' + name + ':' + clientIp(req), max, winMs)) { send(res, 429, { error: 'Bahut baar try ho gaya — thoda ruk kar try karo' }); return false; }
  return true;
}
function userRate(res, username, name, max, winMs) {
  if (!rateOk('u:' + name + ':' + username, max, winMs)) { send(res, 429, { error: 'Bahut tez ho gaya — thoda ruk kar try karo' }); return false; }
  return true;
}
// Validation: username hamesha akshar se shuru (__proto__ jaisi gadbad band)
const USERNAME_RE = /^[a-z][a-z0-9_.]{2,19}$/;
function badKey(k) { return k === '__proto__' || k === 'constructor' || k === 'prototype'; }
function validImageRef(s) {
  if (typeof s !== 'string' || !s) return false;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(s)) return true;
  if (/^data:image\/svg\+xml(;base64)?,/.test(s) && s.indexOf('"') < 0) return true;
  return /^https:\/\/[^\s"'<>]+$/.test(s);
}
function validVideoRef(s) {
  if (typeof s !== 'string' || !s) return false;
  if (/^data:video\/(mp4|webm);base64,[A-Za-z0-9+/=]+$/.test(s)) return true;
  return /^https:\/\/[^\s"'<>]+$/.test(s);
}
// Pending signup 30 minute me expire (username squatting + db bharna band)
function cleanPending() {
  db.pending = db.pending || {};
  const now = Date.now();
  for (const k of Object.keys(db.pending)) {
    const p = db.pending[k];
    if (!p) { delete db.pending[k]; continue; }
    if (!p.exp && p.codeAt) p.exp = p.codeAt + 30 * 60 * 1000;
    if (!p.exp || p.exp <= now) delete db.pending[k];
  }
}
// Chat media signed URL (24 ghante): bina sahi signature ke kisi ki chat
// photo/voice nahi khulegi
function mediaSecret() {
  if (!db.mediaSecret || typeof db.mediaSecret !== 'string') db.mediaSecret = crypto.randomBytes(32).toString('hex');
  return db.mediaSecret;
}
function signMedia(kind, id) {
  const exp = Date.now() + 24 * 3600 * 1000;
  const sig = crypto.createHmac('sha256', mediaSecret()).update(kind + ':' + id + ':' + exp).digest('hex').slice(0, 32);
  return { exp, sig };
}
function mediaSigOk(kind, id, exp, sig) {
  if (!exp || !sig || Number(exp) <= Date.now()) return false;
  const want = crypto.createHmac('sha256', mediaSecret()).update(kind + ':' + id + ':' + exp).digest('hex').slice(0, 32);
  return tsEq(want, String(sig));
}
function chatMediaUrl(m) {
  if (!m || !(m.telegramFileId || m.imageData || m.audioData)) return '';
  const s = signMedia('msg', m.id);
  return '/api/media?msgId=' + m.id + '&exp=' + s.exp + '&sig=' + s.sig;
}
// Telegram file ko server se proxy karo — bot token kabhi client ko nahi dikhega
async function proxyTgMedia(res, fileId) {
  const j = await tgCall('getFile', { file_id: fileId });
  const fp = j && j.result && j.result.file_path;
  if (!fp) return false;
  const buf = await tgDownloadFile(fileId);
  if (!buf || !buf.length) return false;
  const ext = String(fp).split('.').pop().toLowerCase();
  const ct = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', webm: 'video/webm', ogg: 'audio/ogg', oga: 'audio/ogg', m4a: 'audio/mp4', mp3: 'audio/mpeg', pdf: 'application/pdf' }[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': ct, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=3600', 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' });
  res.end(buf);
  return true;
}
// ===== v4.3.2: Answer key — normal test ka score SERVER ginता hai =====
// (app ke question bank se bana hua; hash = sha256(norm(q)+opts) ke 16 akshar)
const GW_ANSWER_KEY_PACKED = '000296a93751c308:0,0007b0498e5c5de5:0,000883033dc6e53a:1,000bc65a600c8b04:1,001c312fb78d7bee:1,001e05ff637514e3:3,00332c9d64543d7c:0,0035f1ca684c0e39:0,003742fd52126162:0,00375d7be29f46ee:2,003d0e86a8f95902:3,004006fced149d38:1,0041df802fc0c367:1,0045a1a5a9440ef1:1,004dfb584072ef7a:1,0050f5e82884d262:2,005964096f179e6d:2,005e9b588b95bd98:0,0063ed59b24286a4:3,0063f3df2687b4b1:1,0065afa2f1714ae2:1,0085526d2c9e4ac2:2,0085a430a3aa5460:3,008efb631497baab:1,009178e4bb77a9ac:0,0093f9efb7a31156:0,0096cdeaddebbe00:2,0097b5d2b12233e0:1,00995ef1cc7579ef:0,00a4ee9e06271a41:0,00a52b663a0aff3f:3,00a6e6b6cb0868ad:2,00a7997f7ac48418:1,00a84090de5e9e4f:0,00b06b6f6cc57097:1,00b136e2b550b806:0,00b3b45eec325590:0,00b83f2c402b0133:0,00b8c1741252994b:1,00bedac4527ccaba:0,00bf1ef2c31196ee:0,00c15757e765f5a6:1,00c45504abb4e012:1,00c5634243d4f96d:1,00c8e59c392cb915:1,00dd72da2a535a9a:1,00e08f20067bf219:1,00ec4d0d9e13c0da:0,00ec610155556b5e:2,00f50e0bced27aab:1,00fb47c0312b8245:0,00fbbb14c91f39d2:1,00fd3e9012f9acaa:2,01060143e9cc8dc7:3,010671bcf441bcc3:3,010834df2652b256:0,010db52f7c8f7d68:0,0116eb5e2fc3f858:0,011d124fcd74eb59:1,011eec1fe8d170c4:2,0125a6c43698910a:0,012b6ab2d0e342ab:2,012d13c96eb04808:0,01304b23e661828b:1,01369ed552bf7a62:1,0147b1ff6b01dfb3:3,0164c2784ea78d86:0,01685d5439e363c4:2,0171b72f72f23132:0,01722c011f183d59:1,017c5fa9c679ea17:1,018464803d82bd9c:0,018c8b1f828ec354:1,01932089bd95c2c0:0,01976133af2041cd:1,019e94b402e37ba6:1,01b0731217245fcf:1,01b0bacc61e15164:3,01b1fc1700515ad9:2,01b5d969ea67241e:1,01b71f0b0ab6512b:0,01bb7315082f573b:1,01c53f6b84250636:0,01caacd8c3cbd4cf:2,01cca76e133d68eb:2,01d102debba9e83f:0,01dcd8a0c7bae01d:1,01f64f7194590435:2,01f92267c0c88403:3,01fce46c722c22e9:3,02102bde1cd26482:0,0216771bcbfeeb9d:1,0217ef366b79b5a5:1,021b8997c37ccc75:0,021e4e30f2d913e2:3,02228a6da4ec3110:2,0226687627cdc310:0,022699e142cebb1c:1,0228a02d8b67a050:3,02328a2c0545bfa9:2,0232c221e04ae5cb:2,023f260718fe5f7c:3,02496a3c59d50e7a:2,02597422d93d4cdc:1,0259d86b00d78a53:1,026098248d73549c:0,0260c6f54495ac72:1,0264885ff8d1bc4a:1,026f300ee13a0b1f:0,0274c0cc8c881d51:0,027d31e0d3e16f52:3,029659db27c495e6:1,029eaac7f9fb9751:1,02a98c2502402399:1,02a9a1f6b2b422af:0,02be04f9ac324a92:3,02be879ca93b9acd:3,02c0ac0aff5fd83d:0,02c948620106cc5e:1,02d2d8ab9b059240:1,02d49704126200ad:2,02ec4802efcbcb83:0,02fbb4a412bb75b7:2,0301342d1bf3bbed:3,03083da98322d466:1,0308a1e6015e6504:1,030ef270fa3e0bba:1,031096f77139e469:1,0310f649c8437246:0,0317f2cee5113bfc:0,031d00780b1f0b6a:2,031d2aa0f6e6a4f3:3,031f5a576514c226:1,031f60f35f674585:0,0328a7cae036cb91:0,032f543f87cb7659:0,032f92e8b985d25b:2,0339b8aa6bd48718:2,033a829b5a7679dc:2,033b69c8a6eb6d94:2,033f11cda1df3eac:1,0342ae8c8cd46198:2,0344f44c36273d6a:0,034a4beb4da53974:2,035e426462733e8e:2,035f6153a5706589:2,0362047c39b6ffae:1,03727de0507a7f64:2,037ecc3aee0484d3:0,03824e9e9922f988:1,03825ed17a2fb06d:0,038823a8c559a71e:0,038b1e573738b017:2,039075b1c4971b2c:1,03909bedf2c6dee6:3,03a1c65008a27164:3,03a43819795d5e59:2,03adda46a52cfc39:1,03b2ff97049c3c9e:0,03b5e43856af4589:3,03bf53879d4ece9f:3,03d8c24beed7955e:0,03e02657a680f77e:0,03e9b9ee1f452e21:0,03f3e03c64bc530d:1,03f5699fd2c1a0ae:0,03f6923652beca34:1,040b76954088a38d:2,040fd0b614247382:0,041b6bd24d781f0c:1,042426c955742f92:3,04339dc19d029c79:0,04343223879ab950:1,04412589da804a92:2,0443216e0f68d366:2,044ce7acfc33527c:2,0454789083746d7b:1,0460147e7163a06a:0,04622760d7940a1f:1,046d8fb06ce48d54:0,046f6d17adcff6e6:2,0473a8e68b72929c:3,0474e4650b01c314:1,04766ef1a151c81b:1,047686330173d3b8:1,047d41e351dd7cc0:0,04880d44695b73ba:1,048fff0fec3dbc72:2,04951774704f4736:0,0499a51612056302:1,049e4ea3d993ef54:2,04a8edb212268e76:2,04ab7cf7ca0e4483:0,04ac6fa5e752fcb4:2,04b5968d8c57d9e3:2,04bc4a48b0ebd2d2:2,04bee5c276289182:1,04bf0c9d825cc884:2,04bf27fe898d7ec6:1,04caed956562d705:0,04cf0b9a9e962636:1,04d123aa4615738c:0,04deb4f4e534451a:1,04e7c4b7d2f1c0e1:2,04e7c5b71c374745:1,04ef7a88ad038851:1,04f16dc83ac95d97:0,04f2e37154bef2dd:3,050205e6759161e9:1,0504db70879d33bd:1,0509cb6e782ce5ee:1,050a4fc685a70295:0,050b2f950485d76f:3,050e8b82ce886b58:0,0512c2d429c035a6:1,0517240e878397db:2,051e7e6ba43b50fe:0,0528b5d0fc3c0d75:2,052ea4684ae9ade8:1,05372a78bd4998cc:1,05384b25d20d7e79:1,05395b352d89af1c:0,053c0b72cdcd089a:0,0544747093c824d8:0,054999bee6f68b01:2,054e64fcc9634e1d:3,0551d8d9dfbbe7a3:1,05532aa8acdb7cea:0,055529896224e215:1,055e0437a4c5e9c8:0,0560bacc2988d2ff:1,05612d7188fa3a5e:0,05644cd68b731072:0,056be8a580c4a6d3:1,056de7234f4ff78d:2,05798a8d8fd137d4:0,057ac23e76bc92a9:0,057dd0b1b0e87198:1,058950c1f225d820:2,058988111a921165:1,058cf45e8fb3d898:3,05a29508d3037a71:0,05a34e802af918c9:3,05b15e9f456d2380:1,05ba0a344fec7619:1,05be12f0d01ce237:1,05be5cfd23159364:1,05bec710e7bc3498:2,05d232ff8dddacac:1,05d6dc05d90ae7fd:0,05de07391702b8fb:1,05e2dc79eca0c844:1,05ec01e09321bc88:2,060750be8e26c19e:0,060e2fb2dc2f7dc3:2,06103d4194801c37:3,0614cc4f44f4332f:0,061610facde0c498:3,0618dbc57fb93f4c:3,061dd5a994d0106a:0,062e9ce0a7d24c37:2,0636010cb5a1c746:2,063ca0da34097169:1,0646260582788580:0,0647808d8a98705e:1,065e094f550ca089:0,0675892d2f03715b:3,06794a3db2252621:1,067a9040624c1402:0,067e3fbfff634d10:0,06a7dbea5d40bc40:0,06b4cb65163ad504:1,06cba8f561893440:3,06cf012c3890ca98:3,06d13dac4381fc79:1,06d248cff7b39b7d:2,06d500f5b8a8c1b3:1,06d8e675b1cf6fa4:2,06e079ad0e4865bf:0,06e0905bba3e3096:1,06e10db39b002dd8:1,06eb66f19b470401:2,06fa0e6824854e79:2,06fac67e5011491b:3,06ffd2059f52a298:2,07036659f689a108:1,0706babf1c9084d5:1,070bd8272b3a8ff2:0,070c1eff5b43d45f:1,070c8d819f980ed5:2,07155f115ec43e4d:3,071ca9d78a824979:2,0720654f0b5a7a49:1,0727836a63287800:1,0735429a3a75496c:3,07484f564f5a3398:1,074feeb01f5ac8bf:0,075e1894e1b50745:0,0760a3f0c35b19e8:0,07626ae89cc4d574:2,07700eb843a79931:0,07778c5824a334e3:2,077a9dddedf33214:1,077bf1f4688b77a0:1,078a31b2ec1478df:1,078e88515ab3355e:1,079588e92585a9ac:1,0798226d5c70695a:1,0799cd075847d233:1,079d03eef2fac434:3,07a095fd087a48ff:1,07a2df234a944a38:0,07a7c10157c9054f:2,07abc24f9f1661b7:0,07ad2ecff858690f:0,07bc84436ee0e1cd:1,07bc9cac80621cb6:2,07becf80bfeae78f:1,07c35259102849d0:3,07c9965fc5068fda:1,07ef2899476ba1b7:1,07f3b4f30522f957:1,07f3f0dee272d86d:0,07f987356d9b249d:1,08060ef75ab4a2a9:0,08089fa710d8de04:3,080f4bcdb99d57e8:1,081058a76494cbbd:3,082608abcd53badb:1,083194d44d72dabd:3,08410fbdbc952b16:0,084eeb8a094282d9:2,085af62000e3da7e:1,0866aed847603ae2:1,086eca5a08756886:1,086fe5f5e56ddf3d:0,087647de3cc6c93c:0,0876604d4ad13bd3:1,08792c0f67cf32e8:1,087b2764a42b270f:2,087b4b7e384d27d0:3,0885e5abfd0d1579:1,088bc16085f46084:0,0891492cbd007625:0,089c4a2cda9c7d51:2,089dee01d3465354:0,089ee7d5773d4827:2,08a10a434964a9ed:1,08a3bdbef0cd2337:1,08a4a208d7fa83de:1,08a4cfd5ca35697c:3,08a7a7a81b0277b3:3,08a9fc715a1fbf68:1,08b260a8f77b0186:3,08b339001a783acc:0,08b42a2b6d0443b5:0,08bb713149010b14:2,08c400a393a1a1d4:3,08c47fe458ae4e9a:0,08c8187e862de119:0,08d2a0d15359e13c:0,08d46659bee73b7e:1,08d561d2ba7a1b1f:1,08d6c616d8b7209e:1,08d95ead9f46de06:0,08dab3a813142820:2,08db47690047ac2e:1,08dcdb276e39b1b9:0,08dda79d80d5dc1a:1,08de1579214279fe:3,08f03048f547c992:1,08f9dca6d9e1cd6f:0,08fa9caef9f8aa9f:2,0906bff39e47fee4:1,09071a0e5bb8b4b3:3,090acb8e3c55c0c4:1,090cba92c957a470:0,090efaca8ff4b3e2:0,0914f0e56597114e:3,09192056379b09a6:2,091958dae715be79:2,091cacc4a5b714bc:1,091db0566821ddd7:1,091f8a972ae00115:0,0921d13b47077a25:1,0922273c1db199cb:1,0924c8f81044de0d:1,0926168825d3782a:2,0928f27fa616eaf6:1,093eeaebb8378c30:1,09430ce30caeeb08:3,09451b924e857b26:2,094aadb682d8fb8b:1,0956ca9e5ca09c1b:1,095f04d26f0a04f7:0,096015f06f2df63e:3,096375d2f0a4a0bc:3,0971d78c9d6c2d1e:3,0976e8a0209c4b5d:0,0977f5e0c55b690a:1,097f1e3d3afc95de:1,0980a3d7aa4158a1:3,09848c08f622b3e5:3,098557bce8a75fdf:1,0985c5b11677d77b:0,0992181a18c94e6e:0,09969e447f216faa:1,09983cf295cce5af:3,09989da75ba44c88:1,09a2bb1754f0eab9:0,09a8f198aa551305:0,09a9e82d4c529b07:1,09ac5631baef4f44:3,09ac72b851d40896:2,09bb2526d4db820f:0,09c2b357a90d5c15:3,09c89f5202f54749:2,09cb8391a2503af3:0,09d19fa436f3ae80:3,09d72d554f6ed723:2,09e2d373aa7fa8e0:2,09e3923bd964f3b6:0,09e8a2f6d3d2c3dc:0,0a04d5b314e6cdcd:2,0a107d7d26adc78c:1,0a142dac81d23337:0,0a17270d07c7f7a5:0,0a1acc0a41e52941:2,0a1e3e3ba5f3c78e:0,0a1f5dd0f0839294:2,0a274d654e167082:0,0a276c65a33c6e0c:0,0a2772d28dc708f7:1,0a2825faf11f419b:0,0a3345348bb95a0e:3,0a358299cf15cb15:3,0a4283d2f12d5550:3,0a4f3e7321092aeb:3,0a5a4b97a362863c:0,0a60a8c21848f665:2,0a7a9c9b78ff54d2:1,0a803567e368b578:0,0a82ac9a48d4cbb9:1,0a8bd87c290f6745:3,0a9253d6e1808620:2,0a938ca8d91392eb:0,0a9edc3b51621078:1,0a9ee136f665de29:0,0aa27df9f49e3c7c:3,0aa3f30e8c098c08:3,0ab283f2fe8c2696:1,0ab8d386bdd328a9:0,0abc2759c4e7645a:0,0abf604e2adccd3f:1,0abf942685b81f17:1,0ac6580dd9e76970:0,0accc82fac5cdc9e:3,0ace207b719272a8:1,0ad1099eaad172a0:2,0ad24af3dcacefde:1,0ae56491b4d58519:1,0aea9013edcb6ec2:1,0aec48174d0b57d3:3,0aef2ed31402feb2:0,0af1294478b6f067:2,0af8c441cda475ae:2,0afdd55b99292031:1,0b01faec4010bf73:1,0b042e72968d0582:1,0b0fea67bdd530c1:0,0b11c776a8379ac8:0,0b156e6e5a08c41f:0,0b1c503f08640099:2,0b20d2f92d0b2d57:2,0b272f1e08d27664:1,0b2e933385bfc373:1,0b34a57ddd4c1f1d:1,0b4093cbfc8f2e27:1,0b45a0f9e59b956e:1,0b4f857359b4d2a7:0,0b56fc04fe5db64d:1,0b59bf1197b19a65:0,0b5ec25eeba2c0d8:0,0b614a7cadd12707:3,0b635561e68fef58:3,0b73c56363c2e447:0,0b774f5573ad2b0a:0,0b7f28628024c3de:1,0b8134dfc278a115:3,0b8b4a0262956f0a:0,0b8da93f42c2c0cf:0,0b94cfd5f5e65799:2,0b9c0818f2e3d721:1,0baa2885087eece1:1,0bb2299381e83ea7:0,0bb55d42581dfe76:1,0bbc33b83b1ccf59:2,0bc7a289fb35631a:1,0bd6fe1c7452c7c1:1,0bdb5373d341deae:2,0beac537509f77c4:1,0bf1785209506f67:0,0bf1c89a917afdc3:0,0bf448d1501935b2:1,0bf799358640c70c:0,0c0c535d099e3a0e:2,0c0d10315eed128c:1,0c0fd255b53a69ef:3,0c17154c34ad39ea:1,0c17fb699e794816:1,0c182075572869fc:2,0c1b54bb4a198cd9:0,0c2737e0d39775cb:1,0c27c71d2449cfe2:2,0c2eb85f9cdede9f:2,0c3d4561771771f8:0,0c4620fb8a551bbd:1,0c4774b84f79ee4a:0,0c5633e2fa36026b:0,0c586e329f797cbf:1,0c60412c3916bf02:1,0c606305f10976f1:1,0c83a06e1751fd10:3,0c9613448a97c4d6:1,0ca82e107f686aa0:1,0cb075c8cb9ce897:2,0cb86ee627c16f6d:3,0cba314a5b44100d:1,0cbe0b03a81eceb8:1,0cc3f924d7985a44:3,0cd175e65211d466:0,0cd3f1db91580643:1,0cd3f4ab39f17f17:1,0cd4a99f1b0b0b34:1,0cd779795eea1a51:1,0ce06cb545949fab:0,0cea77c73c3fb7f0:2,0ceb704e67f8f85b:1,0cfabf43271c03cc:1,0d06ef2dff6d5238:0,0d1146531ca467bc:1,0d183506ad6b668b:1,0d1975a00b5bfbc5:1,0d1bd7299c41348c:0,0d1dddf3fd1ed418:1,0d266560ed2ebb62:1,0d31865bca11dccf:3,0d388d325c504e92:3,0d39fc912d305a61:0,0d3bbbc18d1c6c38:1,0d3c8afdcfb05fc8:3,0d3e6232eae4aa7c:1,0d3f7322087b6419:3,0d4b5ce6aa310d72:0,0d4b95aa88b1c56f:0,0d505da495e531f4:0,0d5160f1ad8477ce:2,0d5612cee577fb10:1,0d600503cf3fadce:3,0d6963444f306f43:2,0d71cdfd22703687:2,0d7df1fb093b66b2:3,0d8676b356612b7f:0,0d8e58eee5be53c8:0,0d97330ed5d71bb3:2,0dadeba557724b2f:3,0dae252c0c71c5e1:2,0dae8e977cdd44bd:0,0db016b1898a9e6b:2,0db0b8b16daad539:0,0dd172b7935b2a5d:3,0ddac966bbaa29f4:0,0ddcc06cf782bde8:1,0deba736ce647b45:1,0df70736cf5662b2:1,0df9b94a1f671d7c:3,0e0131aa51e058e6:1,0e04c32b073d96ca:0,0e08fde73c98f795:0,0e18777a8e334cea:1,0e1878c090c7dcf8:0,0e1cf2f98c4a2af4:1,0e1f8e621056a442:0,0e2d0fd36fc4c53f:0,0e312104ddc3b3d7:0,0e3ed47359fac462:3,0e3ef9434a1dd814:1,0e428c5c20511bea:1,0e46b62f99a81512:1,0e5901eca3e769d7:1,0e6573d80e5020b2:2,0e6f17232ca4f655:3,0e746834390c5a75:0,0e84f7f57c32c4ac:0,0e88f1a3f20dfc80:0,0e918baa5d2242f7:0,0e99736c2abf6542:2,0e9db8ec2ed3ca79:3,0ea4446f94b91b56:1,0eab10d47cd86bf3:3,0eb3a9f050f23ecf:0,0eb6c779d187719f:3,0ecdc50e6cea01ef:0,0edaeb3fa68235b8:1,0edcc971bb431631:1,0edea34644e74fde:3,0ee456f0cd8627b4:0,0ee77cf7f092965a:2,0ee9956ca986ec63:1,0ef41cb13cdafc14:2,0ef62ba2b2ae45bb:0,0efde1de906b1a3c:0,0efee06fa3c5f352:0,0f01f9ba6b917095:3,0f073cfde67129d9:2,0f097f4e03de67ba:1,0f0d5aa25938698e:3,0f0eee95f1f33245:1,0f0f4faf7963760a:1,0f1feeec49860242:1,0f27749b6e77ddbc:0,0f31cd8df6e400fc:1,0f3222d06e7191ca:1,0f361f7646c82521:3,0f3b525af0f34107:1,0f3b660bf5365506:3,0f3fbc4331af669e:0,0f4256bda630138a:1,0f5dd2a8c83d3878:0,0f628538e087f57c:0,0f64efb035f87d93:1,0f747e5569e39fc8:1,0f796ac144b010e0:3,0f7984a9e8125ec1:1,0f8a3dca7cf0ea41:1,0f9117df3dada84f:1,0f929cea890e8dc5:1,0f95caa54f6afcf8:0,0f9ca0267c7467ed:2,0faa2d15fc36a192:2,0fd62dba91495a79:0,0ff4a1d3bcb41a0e:0,0ff82251ba77a0ec:2,0ff9c467584d6db0:1,100272ee0555ec29:2,100311b51ad17ac7:1,10069d2f747fdfda:2,10099d2640fe9481:2,1010a1a0513fc581:3,10135b2cae1dfc43:0,101af532352a7bdd:1,1022eaa6ba422003:1,1022f1f40df98faf:2,1026365d94a64c36:2,1026b8d6122c0e05:2,102bdb7ffa88382a:1,103162e5c82e8a8c:1,103c7d430688a38a:3,1042e269a807f4a0:0,104550062068b9ad:0,105cd4cad37a6fb1:2,105d88493cbb4fb3:1,10666b67bf40dd54:3,106ba62b0caa9fef:2,1074dc5dd5f65fb5:0,10787a6c32c60dd5:0,1085a42834cd5477:0,10896757024baa06:2,1096d0c6dc0d7d35:1,109d2c809a11e65d:1,109ddd8ac5d7f1ae:3,10a5f25821e2948b:1,10a6e99360e688f8:1,10b36acc7ab8f978:1,10cd0f49bbd42073:1,10d33f84c9742110:3,10d908594a177670:2,10d9e413c156e29a:1,10da5d0f03cc80f6:1,10dd537692db5ec9:2,10e293499cd42891:3,10e6ce594039ccd2:1,10e74994c90804ba:1,10f1dd226f682400:3,10ff66f6d1046dda:1,110681e1af8c8d23:0,110804fba4ffee4a:0,1115253ff5528152:0,111a55d4ccc8cd96:0,1120022da1e968bb:0,1132a3450bba8996:1,114a1b71777608c8:1,114f01ea77524d57:0,11531aadbaba981d:3,11581d3a705e2358:0,116205f5663b5e96:0,1165f7dae4ae2503:1,116d68861a8a7668:1,11808de7c7f1af84:1,1186b751df227bfd:2,1187d37e4b895541:0,119034305d7c14a1:0,1195a29edd72b972:3,11a60e1bb227af64:1,11adeff01ac0031c:3,11ae58ff3a0b9e74:0,11b3ecd7b3318e28:1,11b93d71fb6a6eda:1,11ba7bc5b706d6cd:1,11bca28e1d6c6d01:1,11c28524cc22c504:0,11c628f527e52a15:1,11d9156f08527fc9:0,11e018f4a747fed3:2,11e04338229203d0:0,11e4d2b8ed6982ac:3,11e644ee11057d6a:0,11f73fe87c0dff5b:0,11f9f5899ead69d2:1,11fcf9e6f3603538:0,1206b11189bddc3a:2,120f7f5e68a5dc1e:1,12174ffd21733245:3,121977fb13a92073:1,121ba0cc9156305b:2,12202b45effd6aad:2,12241ea599a5945b:2,12260f1806eccd56:1,123ba6d5eb3c058b:1,12417e90a0bd9fff:2,12441857055c5483:1,12457219bb4dca48:2,124c06805aa49a13:1,124eb2bb0a319ca9:1,125ae0956727f0d3:0,125b1b90aefc21bb:1,125e7039aa3587a5:0,126f14bacdec85a6:3,126f356d9eb1e569:1,12746cc378894057:3,12758f45a38f9fd2:1,1277e62a05575cff:0,1277edd3b79fd238:0,127818e6ffdca846:1,128d49b45c3120be:1,129bdb593d5a2260:1,129f9bdb662d3147:3,12aa5f1be60aa015:2,12afe7b18aeae284:3,12b36fb49d20d322:1,12b7a770bc8a08c5:2,12ba98b86ca2bd9f:1,12bafecc426210e7:1,12bc44f5b0032fae:1,12bcc1aba728d86b:0,12c4fc7b41c7af5f:0,12c5cdd54ba6633b:2,12ccbf25fc403eb7:1,12d6a0b95a2d091b:3,12d7b8ec00acce03:0,12d7bf36ce0f992a:1,12d7ffbcd01ec21b:2,12dd1facb0997255:1,12e4dd60141cce54:1,12e871d73284896b:2,12eb342d8a9a6ecb:0,12ebfefdece7425f:2,12f709c740043eea:0,12f8ae59518a1d7e:2,12f9ff5e7321af15:1,130aaea6ed51954d:0,130db469d5743837:1,1318381354682bfe:3,132899773400a669:0,132d3507e09ebdd2:3,13370356b4fc4e21:1,1337b5071ec6ea53:2,133ecfba6260981b:1,134148bf25394d80:3,1345c064a20c6f65:0,134cce1c002e0c3a:1,1351ab1737d3f87d:3,1354908dba10c37c:0,1355cd3f2b6f48a4:1,1358d10cc3ccdd05:1,135bf151fe5fa446:0,136763198048b0f1:1,136d2d1cb3321953:1,136dcf5905f6a422:0,136e16f569b23faf:1,13720492cb1730b2:3,1378e159b8068a2f:0,137e5b6d649d12eb:2,1382dda3e9b22af6:1,1385a9910cf0f0ae:2,138e149cfde83deb:0,138fe5e61565ba67:2,1393152efb0e126a:1,1396e19b89e1cbd7:1,13987f11f6c6f690:0,139e8643152610a6:0,139ed881006e538c:1,13a3f552eabd92ba:1,13a8d0e743305536:0,13a9a14fe986598f:1,13afcfb752da0dfc:3,13b20395ed08d4c2:2,13b6beb36dd275cf:1,13b72f7ad01112e9:1,13b9d9cf321a5a1d:1,13b9edfb01d8b1c8:0,13c645518eb131c4:1,13cf48497d658d68:0,13d22879f8c0bff7:1,13d232fcf3b33366:2,13dad65f2c73a1ff:1,13e82cb1ea880396:2,13eb0186886ec505:1,13ee31f04706e54c:1,13f17dca05e254b4:3,14000bf69323cd94:1,14015657d510aba1:0,140c2a3e58718029:1,140e46b33753e805:3,141914da371edfde:0,141a620446a376ce:0,142024c30da63b4d:3,1426b7e054fa3fce:2,142d604cbdd8d578:1,142dcb8f95e9bb4e:1,142e787ec7b24fd2:3,142fcfc55f6cfd6d:0,14337938288a9a6c:1,1433ea56835dd58d:3,1434cfd92b9c0a55:3,144e0478d4b57b4e:1,14529f5d44b63c59:0,145c5339f4657d65:1,1462f880e9d05f0f:3,1466e55e838592f5:1,146b297ea4305fdd:1,146b3a9986679810:0,146b48f304406e0b:1,146f2d893657be58:2,14714578fe50ada7:1,1477cad258810a6f:1,14790111bb990e3f:1,147b4a2485dc2987:1,147b97ca59f8f084:1,147c96028cf0f7b7:3,147caaef1a4fcde6:2,1482c739407fbbd3:1,1488bc0063db94ac:2,1490326a6ca0e5c6:0,1492e2f987b98e4d:1,149896a2a850cf22:0,149aa6378806c6c3:1,149cd33ff900077d:0,14adf36f1d3f398b:1,14b4b6346c9925b9:3,14b69a9e847f439f:1,14c3fe523c43a437:3,14d5c5d0441beaec:3,14d9bd449bbb5549:3,14da3baa6b447b76:2,14dfea498b169f59:1,14e1fd5b8c08c456:3,14efad7b17816091:0,14f86c009a60229b:0,150108f90d22a96e:3,15015bb8085b01f7:2,1503633f6805555b:0,150ada08166799a7:3,150eec413e6d67ee:3,151341965a372cc5:1,151c74ed8003e831:1,151f5a18e7f5ee87:1,1523b4dc22229b0d:0,1525906b05f729a3:1,1529d5cf7043706d:1,153230e28a5c05f1:1,153cad0a15b30128:1,153fb1f283f440c2:3,155d0c7ec965cb36:1,155e7c4030456ef7:1,1560b78ec701968d:1,156147225fb24a97:0,15645a75923eb8dd:1,156876a289ef21d0:2,156948dc51c4eec7:0,1569f908a87960e2:2,157160d7c3a91f09:0,157c39f51b789dc6:1,157cc90a1d2f1d9c:0,158348add9b50066:3,15a1bc4c86ac1263:3,15acec4a81c16c04:1,15afcf39121b3c42:0,15b92b12c7f33077:1,15bc8bb60dfd66d5:3,15c0d61b898cdf9f:1,15c26f326010bc7b:2,15cda577cdbdfe63:0,15d3a5b50dccb421:2,15d9c8f670666059:0,15defdc962d2fc7a:1,15e266bc146c8dd6:3,15ee572d4b05c379:1,15efa48b93e88a1c:2,15f3fad98248a588:1,15f582dfdc456fcd:1,15f75c4930bfd8ce:2,15fe1a5b42f9b971:2,16057042b915f267:1,1605c2a722e43fe8:0,160760e968ab0ea8:1,160a97cda9e88f6e:2,160c34039094b163:2,160f1ae524ecf615:1,161609cde89e77d0:1,1617062665f9a4ed:1,1619b08a37594692:3,161f49130eacd5d9:2,161fb4421a98e46a:0,1625f20927282dcd:0,162c32e091805db3:2,163780b3c3a415cc:1,1640a8dffa125c83:1,1646b8827c78fbce:1,1646ca6d12705fa6:1,16506828ac94f002:0,1668f043d1b770f6:1,1669fde449fd68fd:1,1670c14d5b79dad0:3,1672c7b832b7ba1c:2,167a0d01e1e0684d:2,167cc489ffbe8819:0,168020ef99009c52:1,168280513c6f2abd:3,16828e8db5f3d20b:2,16915a500ca68170:2,16927bbe2700ca9a:1,169b14905f21fe7d:2,169f03b218697b13:1,16a2132f2b6a1240:2,16a2a86c7bc39cbd:3,16a2da1aede8f4fe:1,16a831ff45c04613:0,16afa9fa924ffdf2:2,16b0138f0fc9422c:2,16b39299b22d7e0b:2,16b733400f1f7201:1,16b9d5ba653fa7df:3,16bb93d6afff177f:1,16c342d274f5bef8:0,16c57d0e852f73ec:0,16cd88d406deba28:1,16ce0d85a69551bc:0,16d5a67cc6633923:0,16d62dd42b161359:1,16d981606095144c:2,16de6939cdc49130:1,16e52b57ba13582f:0,16e7f5c8bbd7746b:2,16f17f8a19f88968:3,16f90160ef672fc1:2,17171831e3453c16:3,1718d378160af9f0:3,1719fb55d11b0c65:1,171c04ae22a5f0b2:0,1721c037f5156611:2,172814bd90e0fe64:1,172abd4d00f8dada:1,1733a3f11f91eb19:3,173765b445c7cbec:3,173819cbff98262a:0,173978b82b48fead:1,17461804466b0273:1,1746b478697cb32b:2,174bba310c696f09:1,1758193a38610d98:1,175efec43cf42640:2,175f8659d30c2b9a:1,176702bc22ba223b:0,1767aa6c71884435:3,176ac58fc57a9037:2,176f7469eb19e133:1,177b1e15fbd6c9bb:2,177b372a0f24da5b:1,177efcafc7f71f54:3,17812ce87cee4015:2,17851cc475680bce:1,178be7d6dbb39e54:3,1798196fdbaa7cc5:1,179d7583d67ae254:0,17a1581297cbac79:2,17aee04aa0870bc7:0,17ba62f85366b4f7:3,17bc0dcdcb36152f:0,17c0f4bb5660695b:1,17c4c3e4a193de41:1,17c9675678970cec:1,17e1425e1f845199:0,17e75c6d1a1c8ee4:1,17eb7204ddb0d6c8:1,17edc31ecc9a14cc:1,17f3f184aed7c53a:1,17f4394145f5b7ac:0,17f72be2bbc58b93:1,17fe29810a5e4e59:2,1803a09ae9da2ed2:0,18058d1b07b1cc06:0,1822367f5dde4bad:2,182283bdfa2ec86a:1,1822fed85615bffa:1,18251723b124b303:0,18272919ada0592e:3,1830939f2d2d33d6:1,183a2393f2fc978e:0,183adef79f936927:3,184830593c51eef2:3,18543da7fbd8e486:0,18677925b65b4d32:3,1869b51875727d07:1,189e00d5381dce24:2,189f8b1a8497f809:3,189fa1c571783144:3,18ab058b83c910a8:1,18af90e5707ece11:0,18b2c146cf56d661:0,18b75572f6cb6fde:1,18be5ae21337b444:1,18c494b831985b83:0,18cff25cc9278265:2,18da1f87e91285b5:2,18da57ab8d38ab3a:0,18daaf44f844f7bd:0,18e758f5d1a74f9e:1,18f54a931453f9b1:3,19086ecf60bcc180:0,191593853681331e:1,191638dfaf235f4f:1,1916bb2b3b7301fc:0,19179f852d9fce98:0,191e08c407b284fa:2,1926213c6757b3d8:1,19290829d7b2219f:3,192d625cf0cf42ea:3,192ece201772b4d7:3,193376939453b98b:0,19393e3faca74e4c:2,194de05f88aa479b:3,1950a02228fb7af2:1,1950f8d3fcee7226:0,1959692889fb1dc1:1,195cb689bbf11b87:1,19626e0d6108bbd5:0,1964ffdd439fa4da:1,196b71e8162795a3:1,196c21bda43ceb96:1,196c272cb15d05d4:3,197595c257bd21bc:1,1977e1f08567698c:1,1978260904a379cc:3,198498e6d29c7bd1:0,198e42089bfa26c1:3,1995f6eeb518f2ef:2,19a6e3a6643013c0:0,19a9a47a1fc972b0:3,19aa757b92c0d05b:1,19ac8e390e916261:0,19ac9f9352ce306c:0,19b0327f47cfe97b:1,19babd57cf5fa6ec:0,19bf322b186e701f:1,19c0837b999d7cec:3,19c20ba522977f1f:1,19c476ebab74b22e:1,19cf095580ef27b1:1,19decda2daffaaf9:1,19df3f9c6679a71d:1,19e2dd256ed2f2f9:1,19f4252136680f0a:3,19f4cc054368e531:0,19f5534f3419eacf:1,19f5cd3bea67b311:3,1a09f935e4b9d02d:1,1a0c79334d56f73a:2,1a0d1bc1afffaa1b:1,1a1112de4a53ecfc:1,1a1bf5e353143273:2,1a1e76ceaf94b717:2,1a1fa80cc946b10f:0,1a2399192a277b1a:2,1a2710e6cd912ddd:3,1a2b0f4c2cb824c3:2,1a312e8fbccc70de:0,1a31b34400032f6f:2,1a357e5a1b8cfd9d:1,1a3d5a9f11e92519:1,1a3e97c7f7472ab6:2,1a41f9333dade936:0,1a4398c6bf0202a5:3,1a46c4e8924978f9:1,1a4a0fffe5d29041:0,1a4e9565fd22ee6d:0,1a4f94f1f3869b51:0,1a505529c6b1c37d:3,1a56507e92e60fe4:2,1a62c2f184a3f943:0,1a6e4ce167a0fac1:1,1a6ec3868c134fb2:1,1a71bd3f7c366f40:1,1a753f06e8c6c6a7:1,1a75671d702e6bfd:1,1a7e63e4ebbae92a:2,1a82b97c612f22bb:3,1a8720d0539e7bc3:1,1a8c0635b0d41af7:2,1a9160a0b16b1047:1,1a922d3c4203a144:1,1a975331c2d7f048:1,1a9f523240b35751:2,1aa221dc0ccae374:3,1aa2b0147fb9448b:1,1aa9cb80d9219db6:1,1aae5abbc84ed70e:1,1aaf73918a2e3f96:0,1aafdf96960e4990:3,1ab35c5afaf3b61b:2,1ab6d56698737972:2,1acea7f1d63b834f:1,1ad8b8d03534d30a:2,1ad98ea74f61cbd3:1,1adc20dab535e88d:3,1ae215ce7b75807a:0,1ae4e7e1b1cdda4e:1,1ae84c51613b2703:0,1aef09e80188b3de:3,1aef58b4dc9d1581:1,1af249922f2c2ee2:1,1b00d63216c1f95b:0,1b0d872b14c2a0fe:2,1b0db165e8817c84:3,1b135c024f9ce9e9:1,1b1e8e1437cafa1d:0,1b272b945c881a90:2,1b2d36c11284aba9:1,1b355e4eeb4d52b5:3,1b372d2ad4f31def:2,1b3fee6d8e400c5f:1,1b452e8c7f66a5a9:3,1b457a86cf2b2730:1,1b458d1c08c5cfec:1,1b52494306a3ea2f:1,1b5f2bb1906dbf29:1,1b633ec519393114:1,1b657debaeb4398b:0,1b666a5e4e3e8192:3,1b82796309941954:1,1b8d52d99709b60d:2,1b8e2c1b211e2bc4:0,1b908ab4c56322bb:1,1b915a85f58db0d7:0,1b933fe1eece862a:1,1b94c4f5d243a8d5:2,1ba08b4d6edc3c00:1,1ba91044346ada5c:1,1baa0deb0369eb00:1,1bb0e70dbc34e4b1:0,1bc2c282007aca1e:1,1bca00d52e0adcb0:1,1bccc5faa7715e61:0,1bce295bb3400b54:1,1bceb88431d41d2d:2,1bdede20d93cbf87:3,1be110e00911f7e4:3,1be509223bacb28e:0,1bea295fa458fe80:0,1bea4723d980a85e:0,1bf3d5616b5aea7c:0,1bf59a801e941fa6:3,1bf630b5a69dee3c:3,1bf9603fcb008e62:0,1c00b475e6d39c1b:0,1c035daee9874cc8:0,1c05f607f06ffa25:1,1c1369c5242e5eb1:0,1c169a05921dae33:0,1c17aa55b9eacc85:0,1c18bacb51dc56d4:1,1c1e5d38a9c8a0a4:1,1c2be8380ad9cf01:1,1c2c2c2273b0c0cd:3,1c3292288e4eebdb:3,1c39cc68fab3ad1a:3,1c3d04f8c9db403f:1,1c3fe5b1b1636224:0,1c4299a67cc70bfc:3,1c43f19b6c450123:2,1c471b12311d741b:0,1c49f6bfc51e9a0d:3,1c4ca421c6747f5f:0,1c63e8abc4c5999e:3,1c6e84f5ba64e789:2,1c7d495f49b6503d:0,1c806f6a82f56b74:1,1c8af9de457e9e9f:1,1c951064712f1445:0,1c96bb4724b5af4a:3,1c981b4e4c19731a:2,1ca71397e4e7dd24:1,1cac3341080c2a94:1,1cae6a375960dba9:0,1cb5b13bef050ac9:2,1cc02bbc122325c0:3,1ccfcfdddfe24e99:0,1cd10aaddd00932a:0,1cda69fdb4276477:1,1ce0b2c7b03e0d89:0,1ce4a1beda1f5f32:0,1ce5a4dc65ebf192:2,1cf49cb3ed9a9ba1:2,1cfb57e1fd1ed036:0,1cfdc6d2a3aadf61:0,1cff87eecc7034dc:1,1d03644cba1cc794:0,1d067952e4289498:0,1d0a1b190ddf8b32:3,1d0cb8461f534e12:3,1d0fbb3a1ffb2d0f:3,1d132490a5a8470b:2,1d1ab748c3d3362a:0,1d1bcadca4f457ff:1,1d229cff3f18a955:3,1d2318e15eee3763:3,1d246a0fa5800190:0,1d26a89bc2df6a5d:1,1d2903335e7d866d:3,1d30593cc24b19a9:2,1d35d330d5f1439f:1,1d37b3cfeb50941f:2,1d38f37516878bee:0,1d3bcfd30074edb3:0,1d3f81f8ba188733:3,1d4ce87407637b42:2,1d4da3b1753a7e47:2,1d51cbc6c52c9c76:1,1d5346f093c12375:2,1d634bd0351685a5:0,1d689109a4b9990f:1,1d6cb2b715b7cf6b:1,1d7f2f25033f9790:3,1d7f9e158ec5943d:2,1d82fe7d124a6f83:0,1d839b9f5f064264:2,1d895495f29058b6:3,1d8bd0118f1dbfd2:0,1d8d193e6f3ed9eb:1,1d90807a688c0c5c:2,1d9f427b370aa03e:1,1dae0f55628e2324:0,1daed5e25e3817a1:0,1db612447fa51fe4:0,1db7ba5f67f7f870:1,1dc49e31adf13fdd:1,1dcc88e3c27d0295:2,1dccb6d288564aa6:0,1de275c114b88f26:0,1de4a9878b86c4e8:0,1dedcdc4cd5f9419:0,1df2fac8cf2060a9:0,1df514679982130a:0,1df6b72c026f8d5d:1,1df84071780c939f:1,1dfe206e10244999:0,1dfed93ecc24add2:2,1dff7426fa322376:0,1e0092ba3d1d9549:3,1e0c73c3d3dbf578:0,1e0e489c71faa110:1,1e1a26d2def63e8c:1,1e284dee269d573d:1,1e29b641cee1a6f5:1,1e3ea94a041a7a43:1,1e4b853e9d320602:3,1e4dfa0a712bd3f0:3,1e4ec6887e46e1fd:1,1e5965fd19b972fb:3,1e5b27fb51d9d6b4:0,1e6284de48623ae7:1,1e66555bc0627361:1,1e6e2962a85538af:1,1e6e871b715e927d:0,1e7470f16aaeb15b:3,1e7a881bbeac3c7c:1,1e7cc75045c7a5ed:1,1e80f15267cfa951:0,1e88b2dc74fea32d:1,1e955c8dd14e4ea5:1,1e967a5e840a8fed:1,1e981b16f68b5eb0:1,1ea0f33ed01d6648:3,1ea2134068409bd1:1,1ea707f8264712b1:3,1ea8351ce77f2b2d:0,1eabedb9edd2ac79:1,1eb28277b1440b3e:2,1ec6b0ce15c01c52:2,1ec7d76235c62a73:1,1ed0be83d1f2ff42:2,1ed281aa9fa271db:1,1ed48732f1ce2916:0,1ed8c2280add9886:1,1edcf6f4121a869a:0,1edf975dd5097d64:1,1ee0d8a26a576ae6:0,1ee392457de667d9:0,1ee3e56f754aaebd:0,1ee5d2b2a525186d:1,1eebaf8d3d1a4444:0,1ef10e6e7181d7d3:0,1ef492370c9280f6:3,1ef8fe2db5bbb81f:1,1efc81b3e807e30f:0,1f03712c598f0590:2,1f0477aeb559327d:0,1f04ff6def9838af:3,1f145bacb6fc5cf6:0,1f1c4912934a876d:0,1f2893af55c9bcf6:0,1f2a31caa079b8b6:3,1f2b7f5a3a0b1683:3,1f323e2c52ed0b43:1,1f3b0db8d9491af3:1,1f41b3b0c0b95131:3,1f454bcf093b691a:2,1f4617069a647bc6:2,1f50d51da6b5a664:0,1f51e52cda2f10ee:1,1f5548deac8c6459:1,1f5869f73a20e657:3,1f61cadf70053a4e:0,1f70371519c9c8f0:1,1f70d2696016ba6e:1,1f79477a840400a2:0,1f7e0e55b32eaafb:0,1f82ea2b3efc4de2:0,1f8fe4649c405acc:3,1f9466f04eab72cf:2,1f9525dcbf23a878:1,1f9aa47e9ff09fa9:2,1f9fd209caf8a7e4:2,1fa86ad41f756f57:1,1fb7a765e66d6968:2,1fb80d4860f1f980:0,1fbf074987fe45dc:2,1fc30e099a832722:2,1fc7ded414255c27:0,1fc7fa2034f584a3:2,1fd163b41864cbbe:0,1fd7597e7325f0b9:2,1fd9a3f1f06d52db:1,1fe9bc3ac04960ce:0,1fef54bbc4a0569c:0,1ff062d3502bb339:1,1ff682ff224a1c4d:2,1ffefe9c35149754:1,20011f3ce87f3cce:0,2009b6976c95d66a:1,2010812913b4439e:3,2013fbade50a8afa:1,201e22068e877817:0,2023ac9c037c68eb:2,20276ef8fbdcc781:3,2029061027287262:1,202ac3fdb8151caa:0,202c99f4c5a8694c:1,2034da3b93eeb03a:0,203b74131742c61c:2,2043b8fb0576e13e:0,2052fcdddd8f5b17:0,20561bbad3aa3171:1,205b317217e7111e:3,20617ce82338e5b3:0,20635f8bdd9aecff:1,206e628dde3e060a:2,20789884a345a151:2,207d0b89cb38a8fb:2,2083e6d70fc6d6c9:1,208972badc9743ae:2,208c7a934180c355:0,20a5cc67287a50db:2,20ad5abe5668ad5b:0,20b7b4ea04bae703:1,20bd641981ea621b:0,20c66c0903b90e3a:3,20cfdbfcf449c694:1,20d375888f698603:0,20d49d3904efb734:1,20d65ce08502a7e4:3,20d6b0c45b747765:1,20d6df1113ce5b44:2,20d7944bdfec0741:0,20e02cd2f12a9f05:1,20e5089864604fb0:1,20e7dc289aef7abc:1,20f0da3a408d2081:0,20f7b0044b2485d6:0,20fb3b6c1263c3af:2,20fb76a532c29003:0,210154d0132ae111:1,2101984540197c06:0,2110854eebe19797:1,21153629aa5880ed:1,2117420a91bf3af6:1,2119d07499533231:2,211efdf85c0e1bea:0,2125e15e5939fd5d:0,212f6aac511fbbe6:0,2130adbbdabea3bb:2,21367fa5ab98e260:1,213db26132c62101:1,2142fc6bcfd27c8f:1,2154976e8cb96d19:1,21582e609a6b081d:0,2176cf50165b4f35:0,21798ceb29f24763:3,217b6c12ca5aa3d2:0,217e082bcb408f6d:1,218788c1d7b23b65:0,21905ac50323559b:1,2192165b03878f3f:0,2195b5f06963a2e8:3,21ab68de500ffbd1:0,21add9cd1955c33c:2,21adde5c04c0bdb9:1,21b672167a1be735:3,21b7597296884174:0,21ccd872d25e5c8c:2,21d55e6c82c74146:1,21e0bb77064f4250:2,21e236feccdf523d:3,21ef9eb9c30c995d:2,21f4290854182483:1,21fc12331cd0a4e4:0,21fc9e527f854309:1,21fe490d0a2342d3:3,221592f248ff56f5:0,222487e69b9e019b:2,22262005c43e91c4:1,222feb8227a7e7fb:2,22350471c8e53dfd:1,223b8ce575e47678:1,223f8760c3edbdfd:3,22411e049e987333:3,224a2e54354c0c11:3,2258514b07805146:1,22585a2d2cecd825:0,225e25291c7df589:0,2260c29bc0f762f2:0,226c3a31466be932:3,226ca9cfcb1784e0:0,226e8ab7398a514e:1,2271d1de2dca9b5d:1,22744bdde0441165:0,22746a6efb249e68:0,2276be39077ed4a0:1,2279b01050b18e29:1,227e2c6843e94513:3,22807b48d2a57a30:1,2282e2f90ffa9fb0:3,2282fed400aba4da:1,2283ff3865cefe39:2,22842545d5c63546:1,22856bde2abd649a:2,228bad29dc55210d:0,228f4899ab7bc548:1,22aa74f1bd3cb799:1,22ad85b245cb968f:0,22af52174f840981:1,22b893976e186262:3,22baadb5af51be96:2,22bdeecdc2272dbb:0,22be32da615fc661:0,22c5eefe4cc0418a:0,22c9cabbeddea4b2:0,22ca9980c3008dba:0,22cb9ca2e1e26252:0,22d2fea2af16b791:1,22d42b82bf5abfc0:1,22d4b2099f2e57de:3,22e36003908862d9:3,22e516b296df8b37:0,22ea2bbaafda8ffe:2,22f1aed8008bf150:0,22f28f82f7d8794c:2,22f4d1c05ac1bc00:2,22ffb44f8fbb43a7:0,230c842b568bf22b:1,23104e53b29afda0:1,2312c3b9335ba140:0,231a63bb249e8418:1,231aa7dbd382fed5:0,231d8278919aa051:1,231d8add49066909:1,232900ebdfe990a8:3,232b0e73af2f7114:1,233317f606db0e6a:3,23389ec454727d93:1,23429a617268f489:1,234496556426d181:2,234d5d15758c29c4:1,234e4c0ab5e6b96c:0,234fc6c7db681ef3:1,2354fb70dcf528e4:0,235869a60e75f9dc:2,2358ba3fbbfbb50b:3,235927c1a5ce6b8b:3,235db50d1922315b:0,23762cceef71e1b8:3,237762667214fcac:1,238086de6cb66eec:0,2380cdb8ea47763a:2,238729cbf91fc71f:1,2395309516df42eb:2,23a97aafc38e685f:1,23ab362d4ea7e9d1:2,23ae590a0c7b4450:1,23bd29731843b2b8:0,23c1d25dc84e4662:0,23c2decaae9aba1b:3,23c4ed4db06b3b9e:2,23c8177461456d7d:3,23c8bea402bb27bf:2,23db4ec30957b052:3,23dea7cbdf2fe345:1,23e30c8ffed9c911:2,23ea540a6e19f357:3,23f03ec4db228a93:2,23f1c07523305f54:3,23fd05a63c511fcc:2,2413850d1b1cc37c:1,24180846686ee2f7:0,24195f7fef814690:1,241d13e9ce79bf52:2,2420244643ad09e9:3,2421bf25fe038d17:3,242f40904fffdf48:0,244197fa3265e6af:3,2442f019a3759c0f:0,2446eb9f9cc6ad47:0,24494520262903c4:1,24512040dfbf5e94:0,24553702f6cef23b:1,245ad64dc11345bf:2,245ae938217da490:0,24639d04de49ecd6:3,246ab40bcfea95e5:2,246dd26d101aea73:2,24701cca45a8e519:1,2474da4524a83c21:0,2474ee0202774f39:1,2481c75b98afdc4a:3,2485dc2e5c3e9dc4:3,2489754f27373e3e:1,2494bafcb7088f82:0,24984b94572f3918:0,24a5cedc979eefc6:3,24aa8a1f7d623ebc:1,24b2fb1de58e96ea:3,24c84064eb3f2f61:1,24d1304c122f14b1:0,24d4abea51a6267c:2,24d6200f61465fdf:0,24d7cc1c8b405383:0,24dbe620065a1f3e:0,24ee645830b9226f:1,24f18eb5f6c67c92:1,24f2a467bef92c68:2,24f8456f8aab5ba9:0,24fb5bccb954b941:2,2505fa27b3ab84e2:0,250c5ec301f96813:2,251dcca658c77d0b:1,25254b4fc6848008:3,2525ea8b8218db4c:1,252a5c50a9853b12:0,25324fed399187cc:0,253bae4911385687:1,2544c93d61d3facb:0,254a56e482d53255:0,254ba3e66889d7e5:0,255819bd12204e6f:3,255d9aa16d7c086a:0,2562077d0c9b22a8:0,25716638e364df87:2,257179c1499a66aa:0,2572dae7cf415cb9:0,25752755a4d67d79:1,257542ad41b2d3ec:1,257542d0db105bf1:3,257b01e356c49874:2,257c7b5c233f4640:3,258332d4ca576519:0,259bfeab3de7c47e:0,25abdd5e641f7acc:2,25b0ab9c745e920f:2,25b2cea87a54aeb1:0,25b4e0ad11ef0e89:2,25d4c9603a32ddb7:1,25d6aafc1363a5f5:2,25d7831680c2872d:2,25dc9a242f21889e:0,25dcbab596f50047:1,25e872c5c4d4da2a:2,25f695474e2abbb9:0,25f98582494334f9:3,25fdd84fef433e7b:2,2603e0745c19644f:2,260a98f2e5e00978:2,260b65b6d8b9af7a:1,262226073f54c0db:1,262a1ce5749bdc07:3,262f6480324c2f00:2,26303669112d6044:2,2630d5ce0f3f228e:2,2635ed1f8da29aa8:2,26392a95828b51d8:2,263a2fc8f40403c9:0,263a302592d61506:1,264442617ec83180:1,26532667a8152c80:1,2653a72ff97b2699:1,265c6b97eb56f291:2,2666674c2865afe6:2,2669baed0fa7453b:0,266c5134859d0f25:2,266d697518805944:2,266dbda7e749c977:1,267a88fea7185003:2,268e0e3fb6eb6009:0,26909c65da7dee97:0,26a721f36f9001d9:1,26b262ed807c6081:1,26b64631fcd4cabf:0,26b686f1620d33d8:3,26d243404f201f6b:0,26dae25afb3f58de:1,26f1f03bd68c140e:0,26f50150f2b366a4:2,26f62693520efb42:1,26fee016ab9cfc59:1,270b382a30129063:1,270dba64fbc38bb8:0,270f5c3be7685219:3,2714c77f3a34c1e6:1,2721c7d47cadad1d:1,2727db1253a060d0:0,273306328ae234e9:2,2736cbbd2e906f14:0,273967af56520233:2,274378c2968efd15:0,2744812972bc1f30:0,274ce30a19e0bd91:2,27512771bf7bbab1:1,275366d50a73813a:3,2754900dcad2e3b1:0,275e66762d27384e:3,275e6d9cf73c9fd4:2,2762ddcd656efe69:1,27674f21cddd013c:0,276bf532abb6dc56:0,2777bc33f50892a1:2,27801088ad4615f2:0,2780ce988d630376:1,278716b72303c88a:2,27882f47aff41def:2,2789bac54749fd96:3,2789e1bab9bcdb6f:1,278f245751f372e7:2,278fe44b10432ab5:1,27904c6e9dc3dd57:1,27a018c83ad249cc:1,27a3c740107d20bc:1,27a489340da6f567:1,27a4f23c29ea57c8:0,27b3680d3dfbe539:0,27b6902b84d9d3a6:2,27b90b9732c95240:2,27bd6ad0a7e253a9:2,27c4e78cdc694409:1,27c6465135db6bea:2,27ce5d8a48af2fdd:2,27cff74fc2cb6027:1,27d230c6fea90d73:1,27d56008ae79410b:1,27d88f90b14e1eda:3,27da276016bb4eef:2,27e01a57a3eca6d3:3,27e95a9f876033b3:0,27fa8914055ce109:1,27fc8ea3dea87a0a:0,280011a171448f68:0,28070b9aca8e8563:2,2808b5648ca9e299:1,280a196a01d70b52:3,2811489fb26e7274:1,28147ed891e5b3f0:2,2815d94f1f482b36:3,281c5cbb9e40b786:2,28263c02530f46c4:3,2827b847f1bca182:2,2828fda92d8b5c55:0,282f9d2c9222b678:1,2830dc627446c83f:3,283259774db33a6e:3,283966c28867cb2b:3,284066cb9ec57c01:1,28413d8fea84d615:0,284998c4bf4e69d8:0,284cc7e100394f48:0,28515aca687d5530:1,285e5134f8fce230:2,2860257dc1651fb7:1,2886f09e6a7e8d9f:1,28973296ee1ab942:1,28a838b083017692:1,28b0c74ccf04b664:1,28b73d0d44648ecb:1,28bae3537fa56294:0,28c3d96571862ff4:3,28ca0ebcc981f96a:2,28cbdc963e47cf65:0,28ce5d102c962ab9:1,28d034fc245f9393:0,28d077babac3cc7a:0,28d2eae446b891eb:0,28d478b9936fa6a2:1,28da17ce859c1404:1,28dcac09c86df714:1,28e719f999b2ec1b:2,28eb3a6fb87577d3:2,28f21bf911dc447b:0,28f7091bb8cb0ede:1,28f796cebb937b1d:1,28f98142919e36aa:3,28fac023867f1b95:1,28fd8e060f40a3f8:0,28ff29af1362d660:2,29004d3679d9c54d:3,2904bbfe65f6fbc8:1,29112356cccc9bad:2,2913a39ba9754676:3,291b4b7eb54e2f3a:1,29211c2fc91b7da7:1,292db9f4588047f2:1,2931d896f677405f:0,2936bffde933d6c6:1,2944028a9d05de95:0,29466b21fd19099b:1,2947065f42143d30:3,294e11f7393e1164:0,2954b94d08825096:2,29591973306a603c:2,295d46e34d8874c8:0,296726645acc21c3:1,296b5a0569ddf34d:1,296bd827702bcbf5:3,2970a7bd7b2c7f9e:1,2970d9b48861868f:1,29822301de7ee062:2,2983db6644540c1c:3,29898b82b5cfe5f6:3,298e8b38b0bea711:0,299a06bc741803eb:0,299c9b3cc7ef85ed:3,299d10944db81322:1,29a98be58cedb05c:0,29ad97db88bd42fe:1,29af6bd36d58490e:0,29b987ca93cb2a36:0,29b9ae333db8cc7b:2,29be03c6f58e3241:1,29c22a980b74ed90:3,29c24f447180f89f:0,29c340cc28f3fc16:1,29d74dbe888f4236:1,29da1efdb38c3e94:3,29e3f4ce3cc50179:0,29f2ead0fb28d244:1,29f6f5ed81ac7253:3,29f9ecaaeb93fa9f:0,29fa81dd7ed606c2:2,29fd479351bf759e:1,29fe325b038d3a9b:1,2a06d4ffe8924f4c:0,2a0b65151290082a:0,2a0dad8b22a80310:0,2a1cd86339b91440:0,2a1e86cd135251ab:1,2a2506ca94f411e9:2,2a28438ad634e95b:1,2a29a92288b486c8:0,2a2c47595d5f5e10:3,2a2f54e35d1ca298:2,2a44a6534e881ef3:1,2a46cb4c0c8f4e0d:1,2a62b67e55b88a85:1,2a66685c16d43960:0,2a6df8b56721835c:2,2a72680160f16b81:2,2a744ff5b58ef42d:0,2a79e80417c49698:1,2a7aef4fbe12d7a9:3,2a81a206c00da897:1,2a887147ba4b0221:0,2a93681d7d7d1166:3,2a94ee63c3eb483f:2,2a95afa4b4887e74:1,2aa0f518fb916437:2,2aa4ab5d56938b97:0,2aac0b26b8f41f21:1,2aac2ecd1796af11:1,2aadea3fa5b0b159:2,2ab0ae1339a64a23:0,2ab32006eb83b3f0:1,2ab4492dc6b17312:1,2ab982c84d51e04b:0,2abad403b41326b9:1,2abb9cac77ab5428:1,2abca21af5386762:3,2ac1a49dc3fb99bb:1,2ac4c250add586d4:3,2acaf2b782bf009d:0,2ad1a05be69cbdb2:1,2ae4fb6ea5116746:0,2ae9c3df1ffbbb47:3,2aeeb483a17798e1:0,2aef68610473f8e1:1,2af166f83309e6a0:0,2af37ac6e147246d:1,2af91a6a51427bae:2,2b0695c2607de71e:0,2b0dfe6b6878b8e2:1,2b152d2d81143fbc:0,2b152d97c27409f7:0,2b1bfbb60f43d684:3,2b1d97c1dd2d0a6f:1,2b2b35bbf8191362:0,2b2d1805d5a9fc14:1,2b2e3be69b1f07a1:2,2b347e625af1ab6f:0,2b396b7597adc265:2,2b3f6f6af10eb943:0,2b4aef1357e7d29f:3,2b4c20312a5fe3c6:2,2b4e81bd6e6ac1a2:1,2b530deebf2224ef:0,2b533a20ef423d90:1,2b59da163ab8a352:2,2b5be123146eadf1:1,2b64015cfaeb880b:1,2b84993fc59ed738:3,2b948976380cd2b9:0,2b9e6d84f4ccb578:3,2ba3ef28f7b91b2e:0,2bab0bdd23e67070:2,2bab0d141357b861:3,2bb1af4564da9c3a:0,2bb5c1576de309eb:1,2bb7623ae182e7c2:0,2bb7623f8303717f:0,2bb91beeb30fdb82:2,2bba1394d0d9ca54:1,2bc505cb635f301f:0,2bc647c2b0fc1a3b:1,2bc665f0b724035d:3,2bceafaa6e30a9ca:1,2bd6a30c852dec4b:1,2be37b0b9159b28e:1,2bea48cc145fcebc:1,2bf3b8bcae3d2465:3,2bf54b60f19fe52b:2,2bf7e0fc1a647068:2,2bf8288038195693:1,2bf88b6fb0f68e99:3,2bfd13c6793d6194:1,2c005ff744621ebd:0,2c11fe148ba27491:1,2c195848e1d14fb8:1,2c1a3e5074417e14:0,2c1bfa73ed19fa63:0,2c240c3ecd11228a:2,2c2859fcd429d41a:3,2c286e43b39ec65c:3,2c2c90ad7cd9c389:0,2c2db08b6637b0df:1,2c32ab7f031f4f73:1,2c458808a68fbf32:3,2c50c9acfb76a231:3,2c531352205cc733:0,2c58d55555f30a52:0,2c5d4c6e7b77a5f5:1,2c6dbbe4c4abc3c2:1,2c70d6fa09ad7b0a:0,2c7814f276505aee:0,2c789f42e061b68a:3,2c7951b9193bd0ae:0,2c7bb025f4d88d3b:3,2c83a4c5bd2dc4c4:0,2c8ad73db80edea9:3,2c9e1e5815df05cc:1,2c9fc351ff379456:1,2ca8aecace0257b6:1,2cb1525febe5511e:1,2cb21a68a1cafef2:1,2cb61d8db0463431:3,2cbda61dc629d16c:1,2cc2de5810636ea3:0,2cc3c5e9f433ae40:1,2cc8e6845845c062:3,2ccc13cebd8a8018:1,2cce765ca6a4183a:1,2cd62cd5d0c85c99:1,2cd933dab97fe446:1,2cdc059ad869ce75:0,2cdd1c9fe0a01b99:0,2cecd9ed1426fd15:1,2cee87fa0358f1be:0,2ceee462168232d2:1,2cf5cfe7312955c4:0,2cfc0fc8bbe602de:2,2d020e48b9179a33:2,2d0ae710d1e84b74:3,2d104ba71e7cef8f:1,2d106a4caf472e24:1,2d1199003b7cb033:2,2d14c3cfeb56d66d:3,2d181853c8dd295c:1,2d1c099c65a3a3bc:1,2d22796b3b67256d:1,2d2a0f686d78b650:1,2d2cf3c1bc1ea35d:3,2d3343de7972105e:1,2d35ce72199ef6f5:2,2d4531067fa17f73:2,2d48735145755113:1,2d4f7bd229db658d:1,2d5157ae2f73591f:0,2d559fcbe5bf83c7:2,2d59f71cb5ee0506:1,2d5f85e8bd64c450:0,2d64ffc001d76153:2,2d7187447465e6d1:1,2d74a79f0c7bc9d3:2,2d75bf288d10bf30:3,2d78437fb39931d4:2,2d78857d47d16b9e:2,2d7cc7d6cff864ab:0,2d8e8065081a48cd:1,2d9875b8875ef991:2,2da5408cd7342622:0,2da887856d3a49e8:3,2da95676a85cd86d:0,2daee401c1ac117a:0,2db1860ff7708a25:1,2db3a2abed612d9b:1,2dbe59c372c10f7f:2,2dd92093866c4085:1,2dda3a11de579f85:0,2ddffa22326a9a42:1,2decd6d4f45a5460:2,2dee84f1a7fa561a:2,2df32a5b3d208248:0,2df58c496693e8b9:0,2df9bdf41fcb6f8c:1,2dfb334aa58088d5:0,2e12c53224a22b08:3,2e1e5efc31bc4594:1,2e28fbcc9778d857:1,2e2a40c313153389:1,2e2dafe8c47a2519:2,2e351f8a79424814:2,2e35ce055b77f18d:0,2e36a1b074b0496f:0,2e37da140108c8dc:0,2e39affafcd0c189:2,2e3ab43cdddd61c8:1,2e4b4655152465a0:1,2e6425bf71558d85:3,2e64f887e29ef5a4:0,2e677acd6fa47ed5:2,2e6f826a93f5496e:1,2e734bffd6184eb5:2,2e7e6b0dd44d242c:2,2e8f1fb82385e39a:0,2e92955ddc6e0304:2,2e95318bf5bd17e0:1,2e983803ace5b70a:1,2eae5517a012e1b1:1,2eb287d8633f9fb3:1,2eb6d71cfaea90ac:0,2ebd521e27e79824:1,2ec001ad878fb85c:1,2ec10870b0c606ca:1,2ec4355e1f644b03:0,2ec84cc98fa3e07d:0,2ec8ddc6fcf7cf0f:0,2eca5b110f2a47e5:1,2ed5c3cb9d6952f9:1,2ee46f8b84004991:1,2ee83e506b233e10:2,2eecc05db64a1305:1,2eee3ba490e2d510:3,2eef816b7d4928f3:2,2ef7b64dae843293:2,2efafeaf041f20d8:1,2f00c31e92867888:2,2f0696f57593e5d3:1,2f0cb0282b89b371:0,2f1402115b5ba202:1,2f17895f2e4df572:3,2f183e077c6e1374:0,2f18c5ec54995101:2,2f19807d5f1e6471:1,2f1ed9a13bbb8dd0:0,2f2148f6b2c47bd4:1,2f2b2ecac26b804a:1,2f368bd9e1de9baa:3,2f3c2d2def802c11:0,2f3fe25f9e93df9e:1,2f50dea75bc7dffe:0,2f56e82e00cc5e81:1,2f5d24638659db88:1,2f6109ca8a653ded:0,2f6842ccbe7e3c44:1,2f68605d5c1e73f4:3,2f6d168c81a2cb01:2,2f6fe952e42f5235:2,2f70eb37bce6bd03:3,2f71910c4f210717:1,2f744deeac4709cd:3,2f7734ccd6410ee3:0,2f7a6bcbadb5dd6e:1,2f85c095fcb510ef:0,2f93079af84e64e3:0,2f9543255ea02238:1,2f9618d02a8ddd5d:2,2f9a6a32380552df:0,2f9af9f02d887bda:2,2f9bd23099649989:0,2f9cc9316397c949:2,2fa8b6a462943867:1,2fb26a2896604338:1,2fbadf7cd5ca70cb:0,2fc292cebb6255d2:1,2fc2ac2b66762e10:1,2fc672276eeec028:2,2fc85ed132571cbc:3,2fca5cab96fa3cd6:3,2fcfdeed5e559b3d:2,2fd6f4c6db417233:1,2fd776f3b6ea9a95:0,2fd86c37cadfc5e2:1,2fd9179fe5683079:2,2fe3f91cdf5b1914:2,2fe5bd7c8144f2b8:1,2fe82c9dda478a2c:0,2ffa55fa38b70eb3:2,2ffc9b79764f592a:0,2fffd50927e38b94:0,3003e73a62b2f248:1,300430fd6361ca67:0,3004923db58e26b7:0,300799d9fdff46b1:2,3011b5dbc34e0d13:1,3014777efbccf2d9:2,301497520ff0ebbb:1,3016eb1ae536f2b3:3,3018320e7bac30a3:1,3025573306e1fea2:0,302882590305af3d:0,302a67792dc7c33f:1,303eef5c26264061:0,3053e67f00bfcf4f:0,305ac888f01e8e43:0,305b1edf6bb82a46:1,305c8b2be398ea6d:1,305f1f2c816ddb9e:1,305f62eaa926df72:2,308346a8c9b42ceb:2,30925a56f951298d:1,3092be870d36833e:1,30937c0845bb9160:1,3099ab3944dc77ba:1,30a1b6064b8868dc:0,30a3a4667712de04:1,30bfcd433aa075cc:1,30c3a2f1005d17e8:1,30c68ae67e0b83c1:3,30d6e0da49ec4a9e:0,30e683e512cd4324:2,30ee119c4f8edbcf:3,30f7459dc3cbe689:0,310f05f178ea604b:0,31137410a82bc744:2,3113a55a76393a5f:1,3115a7bf00fd3e71:2,311b584be112f578:1,311c75169757f956:0,311fa2f22b3113f8:1,312173935f50caa2:0,312720d2f9f5b357:1,3130dc710ba3eed8:1,313449ea30469771:2,3136efb77bf3ab04:0,313cf486749e4966:1,313d3bf7a0261897:3,313e7cd0f610f704:0,3141b15336ea50fd:3,3142b442d63844d9:0,3145a6d6e67c53bc:1,314f8e4301f26744:0,315601e67770e852:0,315b90b5f22b708b:1,315bf30c78d26725:1,31635127245db6b6:1,316a37c19638fc93:2,316b75e91921ecc0:1,316c692ef4454d31:0,3177dd77953d9a46:1,317886a90039a7a4:1,317b3cee36b219d0:2,31901439df2b30e9:0,31a5c087515daeed:1,31b7b142715872c9:0,31ba07cfdca09d77:1,31c0540845a8dfea:1,31c66ea5e4958b1a:2,31cd0d9d0e241606:1,31d705c13202cc5f:1,31e85d0ed9b6174f:2,31e8e69fd4cf2a94:1,31ea22e5eaae4183:1,31eab71ad0f7e725:0,31efd556968d061a:0,31f0afe299f7c550:3,31fc8c1881108527:0,31fdb73282bba05a:2,32029d2a4c03175b:2,3202d88bdba9b8e0:1,320440b1f05d6be5:1,3205484686f181f7:1,32089331c9bcd33f:1,320dc329adc74c16:1,3214abeef7b33366:2,3216791bbfdd9f63:3,3223a3f373956cf0:0,3228cc64b67440e1:2,323a392668dbb752:1,323ab4f95a4c1a53:0,323bc86aa39962c5:1,32480b53d67c9c4c:1,3248531953cef091:1,324daa78176d87af:2,3251c47f6f30ce76:3,3255ad272b618c31:0,32663aa8d012b529:0,32664b6fa400ee02:1,326c2383ef62a265:0,32759edaf2b94625:0,32767a2650e12317:1,327a7c41bfe7c59b:1,327c4e98dcf14ce4:0,328713cfcbf9bdfd:3,3287db1a9d43e55c:1,329486cb5128d284:0,3296c31c2430949e:0,3297e25f743217c5:0,329a36eaa831bebf:0,329acad65e570715:1,32a4f66f7e525a71:1,32ad9f7c8f8691f5:1,32b2ce7b46b43ee8:1,32be1d4848b21709:0,32c26a1040c67b1b:0,32c830b7aebe359b:1,32c9309f02d6cf52:0,32d349ecc80f6d1c:2,32d6a969c83a3799:0,32db48f525c3fd86:2,32db8385a644de2e:2,32dec4ddf3fd0162:1,32e3d6db905a6742:3,32e58987fd912bc7:2,32eafc66d8db4a89:0,32f0cd9a2e75b3c1:3,32f3ced58df4e26a:2,32f5fec5cd02589a:1,32f95f93b4e0ffaf:1,3305d81a0530323f:1,330ac8f3f7ebb5df:0,331014a3f952aa04:0,3317ac5989ac5829:1,331eb8b111b150e5:2,3321936317c9de22:3,3324346c18084838:1,332afb780c2cbe70:0,332d3f895194fd3c:3,333184411cd3b851:2,3331b59d012ef893:0,334f7dd6d3e842e8:2,335351cce1791de3:1,335450fac16514db:3,3356ee7364e104f6:1,33573e83464e3c9b:3,335912bd2609b84c:1,3359d62705610b3e:0,3360790a32589928:1,3361114178fb2fe3:2,33666dd3c5e64e26:2,3368fd6fc315c577:0,336b3a5bee7be958:3,337dbfdee9407d33:1,33811e1c1fd34dbf:0,33988fe50c013e21:0,33ac710caa621822:2,33acc833709eb62f:1,33b17c37a61ab0c3:2,33b4d7b6d1fb248f:0,33b7140af91c421b:3,33cc333d30137569:0,33d3e571ec3189c5:0,33e9671e41a88f97:2,33f155651c5804f5:2,33fe360ab7e935c5:1,3402158a08d3af49:1,34077f33542aaa1a:1,3407c11dff8144d5:0,340d414f173f301b:2,340d832778f72d32:2,3414fa4e27bc6669:0,3416fb37c1953ae5:1,341ac52e2e5dc3c2:2,341d3f5270350510:0,3426e3d83ff7ac19:3,3429bd4692aae96c:2,342b0e6c26d62f1b:1,342d770a2c869f2d:2,343a1d1c4a083ff0:2,3447f0dc1f1ce42f:0,344b9a25f3c632dd:3,344c58163889b964:1,344d70ca4ea82e89:3,3452a94582e0f87a:1,3453e2c55a349c2d:1,345497e016289890:2,34576c853b4b6dc4:2,3458491d260b53b6:0,345c4a3abd81bd4c:1,345f85d6ad2532b6:3,346484451076801d:0,3464ce0192fe2114:1,3469fb0bace1af74:1,3477e908bd53edf0:3,349056aebdb64451:1,34927a5cffd83841:2,34954cdb258ba838:3,3495794341286283:1,349df87562884d82:1,34a5b1138f7342d3:3,34b1b7aedcf41182:0,34b3b72d271fe2bb:1,34b3eae218c0f87d:3,34b61bc6442a24a4:2,34b87300951cbd9e:1,34c386044dd8e54f:1,34ceb6d146f1f34e:1,34df9771a59b7193:0,34e10db12dfdb7b5:1,34e46ea5502c18fb:0,34eea09f95101ce4:3,34f0567be68e9cfd:1,34f2991e3a6dd667:2,34f491ae6579647b:1,34f672432623a683:3,34f97eed72cf3be7:2,34f98bbd66d27118:2,3501fc954a6c8705:1,3503c9d3f6015d25:1,3514d8a2cadc04e2:0,35190634733824d0:1,351f8f649882e565:2,3523e78ab403bf23:2,352b04be66090c04:2,352c6a2c9c50975d:1,352d46cb91873b9d:1,353699dfc7cbc80f:1,35407ca1f80f2343:0,354787a19a809a67:0,354825659e99032a:2,3548de1c4997791a:3,355386cb9e458cab:2,355bfca13653848a:1,356006077e8a22d6:0,3566bdd9a434b506:3,356f6cd7a9d71885:1,357877f943d50d47:0,357ad9a09fdee5e9:1,357b8fca63c0acb5:1,35885d55967c4658:3,3592fdaac764bbb9:1,3597c0cfc916bdba:0,35a39d2c28db4b57:1,35aea35cff5cb7b2:2,35aef43f9cc64177:1,35b1582f97cef036:1,35cc32df6a4107cd:3,35d16747ad4ef2b2:1,35d92a11fbb520cd:0,35dea48803a38856:1,35e17979c4a46d49:1,35e479df851cfb80:3,35e8ecdb1fcbc079:0,35f1c26420413837:0,35f9f3050fd7418f:2,35facc9a56f2b4c7:3,3608af5bf250753b:0,360dc3f011bc8484:1,361754b22d5c8eee:2,361d22a67607ea3e:0,3620a492c535beaa:3,362880dfc852af8e:0,3628d9cb8b817f2b:1,36306405d3cc9a09:0,3638978de246c3a7:3,363906381ab907ec:2,3639095c00586a3f:0,363ed0a0d2ebfb4f:1,3643dbcfd2800847:0,36443e6fe9240ac5:0,36550d017c9eb109:2,3655ffd81066f12c:0,365a07ee3681b9aa:0,365b30ef922e7b03:1,366369b5b2792b63:0,36673905e86844d2:0,36684c53030eda75:2,366b9a790a79012f:3,366e41a0921be8af:1,36812388f4757fdc:1,368b0e0a740575d0:0,3694715850e25b2f:3,36958482024ecf97:3,369677de52752083:1,369822d909952a69:0,369d698b60e43582:1,369fb4393aba83e7:1,36a857666d768faa:0,36ab363fbf0267c9:2,36b12bbfe99c70f3:1,36b4bbf38526c5e7:0,36b6c01b55278327:3,36b86544ff1bb701:3,36ba73858db17b7d:1,36bb894a71ba6708:0,36bba0ea8065bfe7:0,36bf7232e4cb617d:1,36c0c68af022708c:1,36c3cd6aeed04f17:1,36c95345d000208a:3,36ca0699048b78b7:1,36cc589a73bb61b9:2,36ddce31db516c5e:1,36df49aa1cd354b1:1,36e25feebfe917c8:1,36e6e8a66eed1594:1,36e84ab447003363:2,36ede2f884396ff8:1,36ef2b35c65bdf9f:0,36f53330729d99bd:1,36fad77f8d97eea8:3,370075739259180f:2,3703d64fdbaf1d59:0,3705958c4508d9fe:1,370a3fc6c6e72ac0:0,370d815803654892:0,370ea06b9e974d83:2,3712f67509630cd7:1,371383d6593f1ce5:0,3713b7ba82f20414:2,372507c995963ef5:1,373368a4bfd8ba14:3,373b0d1f14c20b43:0,374346ffd000853d:3,375344a5acc6b59c:1,3758aeb9569ccede:1,375f5f01c8de56ad:0,377a8d9ab184ca22:1,377b983d84e54001:1,378993711eedeece:1,379faf84502886b7:2,37a8c0424fd2c942:0,37b28442f3baf7dd:0,37b814f55d68b2d5:0,37bf50c368907e47:0,37c012e5b786e580:1,37c08f126ef1c9b8:1,37c766278447c021:0,37c76a25da9a2e1c:1,37ca1d97c8ee62f9:1,37ca8e15c9bb1b16:3,37d0e92bcedcb07b:0,37d1aec93ae02946:3,37dc9aa7becb7ad5:0,37dfb9e4563285f3:0,37e81001d904ad84:1,37eb84574ee9de21:1,37ebf465822fa67b:3,37ed90224235de75:1,37f53e230c5903d7:1,37f854b1e080767a:3,37fb49da8d08e027:0,37fe36e3822fd132:0,380776ec816b7ce6:0,38082d25dc05e3ed:1,381af95d92f54785:0,382a85e671e3bc8f:2,382adbc40b56bd76:1,382f09a8824381d0:1,382fc4ce4e8040c8:0,3831ae2ef8eca758:2,3831b192ed90666b:3,383231bab9058570:2,3844cade6d5d7ba0:3,384b140815d9afba:1,384faa7b8a97921c:0,3853224693489ae0:0,385b4ce7aef937c7:2,385d313bcec39c52:0,385ec8f1a8b05f50:1,386762669d3cd72d:2,386e21ee8db5f6c4:0,386fb61c9ed4fb30:1,38799d051d248225:2,387d37042f6271a5:0,388745627ea64cc3:1,388afa942e439d03:0,389b9db26b30e048:1,38a2b4c7834718dd:0,38a30de3e1d12ff7:2,38a43cd3d37d8e99:3,38b48de0479c3372:1,38b4c74a53a25e38:1,38b79d926162765d:2,38c7a8d05aa54475:2,38cab49f507b3c3d:3,38ce3535c4e97c4a:3,38d21b88a447f05f:0,38d24bf4e882b3fc:1,38d9f99ab761bea2:2,38da340845f444c3:3,38e4b2bddcfa6161:1,38edd4eed673b5f7:1,38f840d7cb834b7e:1,38f86bdc5c33410a:0,390238026676410c:1,390456a0f2be355b:1,39057d48cbd60b8e:1,390f036bff44f455:0,391397551a4e6b46:3,3918fb80b767539c:1,39237ddf493bbe20:0,39246d5bab9834a0:3,39248a1c446d8aa2:2,3931b0931cfa3758:2,39336a1416316025:1,393a48cd4bb15fe8:3,3941d3959382cb79:0,3943cd3df41dc740:1,3951c86ce05fc623:1,395e4662a9bbd32e:3,395e83f309ac25c2:3,3964d2fa0a6561d6:3,39653cd43dff9b40:0,396657a384a83ad2:1,396f1e1be8111b02:1,396f20abe02501fc:0,3970421cd3c05143:0,39753bafbb5f7b22:1,39760eda79be314b:1,39808ea9e29c76c5:1,399958bd28b9fd3e:1,39a32a695d8647f5:0,39abdea906168a1d:0,39ad3a67819ef13e:1,39bafb9ce4363408:2,39bf3d3d8917e7bd:3,39c4b9b523280cb8:1,39c5ca116a09bd38:1,39cca21980a449ba:1,39dd8381379c1947:3,39ee058695640fa3:1,39f038f4125b63f2:2,39f378634d633936:0,39fd1485a6e6e834:1,39fdafe5ed132a88:1,3a0774884f50fb54:1,3a0c19956cf329f0:1,3a0db60e6865c282:3,3a111f380d18a047:2,3a1274f88aae1137:3,3a128d00815cea41:1,3a1ceb492d196337:1,3a247f6ba1cc425a:3,3a312e549772c051:1,3a37a9436b6e8556:3,3a3ef2b5474ddcac:0,3a4567fac1d194de:0,3a4a718135cbe583:3,3a4aca2c6b260a6f:0,3a4c329ccf0883fe:2,3a5c7fb96bb72b94:2,3a61c3b072cc2f8c:1,3a7b72562bcf062e:1,3a7dfff37de274cc:0,3a814d5a62a37834:0,3a8dc5ea435e0328:0,3a94bd93cd04b38c:2,3a9f6845e419281f:3,3aa178b3f52aa70b:1,3aaa424eb80c5ed1:3,3aacb834db5faa05:3,3ab70c1de8fd5733:2,3ac36c43d74dcd68:2,3ad0e4e1624be383:0,3ad2a1c6e322e67c:0,3ad340c582174bc1:0,3ad34416e41a60d9:2,3ada039c85f8d6bf:0,3adb5c82e1148195:1,3adea113978af31f:1,3ae01ccd29c57d1c:1,3ae6e5ec8ac25953:1,3aef7e8e6b426a86:1,3af3ab27366a8045:2,3b0ab8f3a022aaeb:2,3b12f69b3450f432:0,3b16cefc7e64cea3:0,3b17097f1a423633:0,3b25987433a5f4b5:1,3b2b5a8261431ca3:1,3b3b3c822a9fa359:3,3b4136b19027e119:1,3b452cbf34f33c3d:1,3b529b1c10264a16:3,3b52a94735064d6d:0,3b54e378f2fa9f80:1,3b5d7fbc3e355ad2:3,3b5fed27390a86e7:0,3b605003b58609f2:1,3b66b7482a07e91c:2,3b69186eeaf918f4:1,3b73c628fe8ccde5:0,3b756429ba1ec89a:0,3b7ae28f3aec4701:0,3b7af617555ce02a:0,3b7d4740dd6584ff:1,3b8a71da6cf8e773:0,3b8db152cb0f9563:1,3b9686a031b1d85c:3,3b99c3ad3f0185ac:0,3b9df3fa6333a2a7:0,3ba0ac1106a36786:1,3ba0c505090cddc7:1,3bc368ea1a9574ac:0,3bc7b9c7d1b5651f:1,3bc8366f1189eef3:1,3bcadcf535aa7fff:0,3bcd55614deeb934:2,3bcd78ab2cc71b98:1,3bd4ebb7928afd21:2,3bd53bb44f15820f:0,3bd8b923abbe9fdb:2,3be92d094e5d0caa:1,3bec6ffae60314f9:0,3bf0f3dd597fc64d:1,3bfba18e97716c1c:1,3bfbcf1b68b0e70f:3,3c00fdb90d2cc0ac:3,3c0b07340265c379:1,3c0e0716599f5a32:2,3c166ae1eaea7fe6:1,3c174ed533e46387:3,3c1ccf32f7a0b345:1,3c22ca43cb60a135:0,3c232c2e7072909b:1,3c32e38287c7e7a5:3,3c3315b200c14c1e:0,3c43a48005c78d31:2,3c480104e05bc596:3,3c49189db792d733:1,3c5c2d3f00062331:1,3c5e50e8cb4a9ffd:2,3c60f388ff5c7c7a:0,3c7135543691dcf5:1,3c7560103c69511e:1,3c883c4c9b2c1e6d:2,3c8f6c1b6bcbcaec:2,3c94b395dd5e1d9b:2,3c95e878363db026:0,3c9d6fef415a96ab:3,3c9fda714234d8f3:1,3ca18bf930659ba7:3,3ca2c52c6bb97c39:3,3ca521d78471a850:0,3ca6bb97e5d88fbb:2,3ca897c0d83c52b1:0,3caa1cae4dc73560:3,3caf59da3310194e:0,3cb8a3380ef7082d:1,3cbb5bd67ea3909f:1,3ccae27cc60fe74a:0,3cd623cbf27f3c5e:2,3cd6f6fa72e2d028:1,3cdb1eb47b976a9b:2,3cdc23ada737ad8a:2,3cf18d677e35751e:1,3cf823d3506dca79:0,3cfa2cb5ca6b1057:0,3d0518de378570fb:2,3d15a5d44667291c:1,3d176d10a4f5f641:0,3d196d96a6faece3:2,3d1d2ffe2da5e182:1,3d20ef7bf245b9f3:1,3d254e3b6681e6b2:1,3d32b41b89983d88:1,3d33208b7150a5d8:1,3d33639c2cd76988:0,3d344c4171a7a796:0,3d35ccde6103d8a6:1,3d41f6385bb82c24:0,3d448518f0e60c87:1,3d47df9f46c395a0:2,3d4cc502b955107b:0,3d4e3529006f1653:1,3d50941b4f438097:1,3d52d0aea3085e40:1,3d545850241f144a:1,3d564b80d942ebcc:1,3d5715e9f10b7c4b:1,3d571c5921eb952f:3,3d5788beaa81e9f4:3,3d583f21e565f55d:2,3d5ab43a0b7d9c61:0,3d6492b3f95b9c8b:1,3d64deaa7ddfcc00:0,3d6c90f41d27200a:2,3d70dcf5a990bdbb:0,3d715457a73ccec8:2,3d716841f8bed11b:1,3d7c5731f6588c30:2,3d810bcf9af6775a:2,3d8163fb3fcef6c5:3,3d875e139d2dd69b:0,3d8acb88d50337ac:3,3d94c6fe03c91179:2,3d9582a0346a6dfe:2,3da0cc36995d80b5:1,3db4ab42cf945a55:2,3db8078bfec6c394:1,3dbe2078624c3ce7:0,3dc1c8561bde0f90:1,3dc5102108db733c:2,3dca0f37eb0581c9:3,3dd5c3b83a6f88bc:2,3dddb67446b6316d:2,3ddf0f1b1df2e318:0,3ddf33fdfae71227:0,3de7b898c5ee115b:0,3de8364ae8196d84:3,3deb026230c4b117:1,3debbaf491f64a50:1,3dee1fee532067b0:1,3df08a0724c0232f:2,3df2728ff74c8a68:0,3dfe6c1aea958dd4:3,3e08756d71961f9e:0,3e0fd7ae9034b577:1,3e1418c6fa2410ed:2,3e18171eb4e40120:2,3e1daa7f5b41858c:1,3e257a52e827f8d5:3,3e26d6b71ac2092c:2,3e3be82b38abe567:0,3e3d31d64a01ab4e:3,3e3d6e71842cb4cd:1,3e402b732e141626:0,3e493696b248e7ee:0,3e4ab2d93174e582:0,3e4d6c254007bc32:2,3e5a5b9bf47862af:1,3e5cee3f0e93f848:3,3e5f201430288183:2,3e6049765241235c:1,3e6c7fe0a59b5086:0,3e72b68c15de9c88:3,3e8bb4be530d4981:1,3e94ba6533814958:1,3e99c58b90119c58:1,3ea3602e3c84793b:0,3ea50d821c4378f0:3,3ea69cd5c14b8bba:0,3eaac5ce9187d3bb:1,3ead2daa97690604:1,3eaf4fcfd6790619:0,3eb04a9b670e4758:2,3eb1f6c2f967ec75:2,3eb44f4f44f3ffdc:3,3ebee57d76e0e3b1:0,3ebf52663f448933:1,3ec44141684fd326:1,3eca2fd593297516:1,3ecb7c297ed61633:1,3ecd28660ffb782e:2,3ecdb658638eadfc:2,3ecfb19406bb2c4b:1,3ed1be76c744c203:1,3ed2fb96fdf02b54:1,3ed5570f03e0b397:2,3ed85e7747432b78:0,3edbcd874fb9a93a:0,3edc6c07771f89b8:0,3eefaf64dfec08cd:3,3f02d7960341d272:2,3f05a7c669a249b6:2,3f0fcc023436c217:1,3f10490409805cfb:1,3f15fa2388d50a60:0,3f1967f4522617cf:0,3f1a2d11a1335bc2:0,3f1dc024036d4572:0,3f20908116d4196d:1,3f2654cf2dc45146:0,3f26563d45a1c51e:1,3f2be0eb60bd2929:0,3f33a34f0d6f1aa3:1,3f384c91e81b2e15:2,3f38a56c7bf77429:2,3f3948afb90136f6:1,3f47ef6eceb3e3a6:0,3f4884f450e3a247:3,3f4d9137dcc5301a:2,3f4e8fc892939b8d:2,3f4fee80d65a4b82:1,3f529fd09114dda6:0,3f55fceb3247b6a8:0,3f5f5e8dc7c00ae6:3,3f642ecda5f69ed5:1,3f663294e23387ee:0,3f683c5a36647ae6:1,3f6dc11a554078ab:2,3f8215c05eecda3a:1,3f846228df2d66ce:1,3f86370967d5a200:0,3f94cb82017a6500:2,3f9cf4dfa3d98f67:0,3fa43451f0087745:0,3faed45cf5f9c2e8:2,3fb09cca9a0b9221:0,3fb337d2d6afe13c:1,3fb6a54f49f10626:0,3fb982fa88b523c8:3,3fc88c2ff2c463b5:0,3fcfe8e57fb79c10:3,3fd9af7328e6bbae:1,3fda864b45fed3d4:2,3fdc374b5dbc73a8:1,3fe121e7b8eb403b:1,3feb20c35e6925f5:2,3ff1fe31235ac6bc:0,3ff270c1bbd5a375:2,3ff3394d5db7f331:3,3ffa3ffe9110ae74:1,40081e27f849dc47:3,401d837224920e97:3,402a59cf615bc3d6:1,402ed65291d20b9d:0,40414f94db648be9:0,4042307bdb06019c:2,404cbca2b32d1138:3,404fec8ea371cc49:1,4057d151f4b330c8:1,405b7b5f8ff856b6:1,406af804caac17f1:1,4072fe941e9aff93:0,4073225a041f63df:3,40754911d0b3f41f:3,407c4e08e310f484:1,40862f9c8a2b0618:0,4087ba624195bdf3:1,408d77f68e5c05a7:2,408ff6352f92f2de:2,4094fbf83531dbc5:3,40a625f99d7ca6e3:1,40a70bc04b20a988:1,40abbf910921a5fd:2,40bd477643b2b32f:3,40c77be3a3c1a63d:1,40ca1499a6950dc5:1,40cdc0c690ce8616:2,40cddb3a4d1f99f5:0,40e1a90bbb0234ad:1,40e1abd68068c4be:0,40e282edee6cdebd:0,40e506a51a4ea4d8:2,40f01f79e1268751:3,40f496d52dd2d9bf:2,410a2c34b7b55b67:0,411744b06b67a116:1,411c04aea358faf7:0,411c09deafc0460c:1,41229018e2c34071:3,41311a4badba31ca:2,41350a195112a37a:1,413eaed718a2a4bb:0,415979dc6a62e05e:3,415b42c8647d2fdd:2,415d1a4d8c41dec4:3,415db838aa56e7ba:0,4165f706c0e05148:0,4166b19eeb464332:0,4169bdb048de84bf:2,41714e93a9008efe:1,41826128efdbf3fc:1,4184ef33f7486f0e:3,418531c80b280300:2,4194229eac4b20c5:3,4199165ebc6a8ce4:1,419958497fb72a59:1,41aaa83b7350c227:2,41aea046bbab0c4d:3,41af29f77e0e8d3d:1,41af6c30ff2817a7:1,41bad77f7cf17168:3,41d0515736569046:0,41d2a31341dfac70:1,41d961371109e466:0,41db25ddc390e9da:0,41e51952aa6c6f38:3,41e7ee2d78ac19f4:0,41f113998c4400f1:1,41f125670df996b6:1,41ff6c382e9245b9:1,4205e4697c84ff60:0,42094a9882317290:0,420c075ad77eb26d:0,420e2495609142bd:0,420fd6f773235b06:0,4210d94e8f924bb6:2,421a60bfc6cafb1f:2,42243e6df7dc9424:3,423519333ac68466:0,42393828885414f9:2,423ae3084bd52877:0,423e53ac2748ac46:0,424013f047b2e09b:2,424555d6d0e2c0d0:0,4247fb52bc2b0ba9:1,42487e29aef24b5b:0,424c7b36f2ebb7d7:2,424f26de49f207d7:2,4267b82f51eceaba:1,426c76cbccee991e:0,426fa261e092b6c6:2,4275bc8cedbc6552:0,4281bc7c738bf357:1,4284ff159ab29d4d:1,42872b6ddc3f2ca7:0,4287abf337053647:1,4287d7bbdc1f1736:3,4297cd9d2f9e12a5:3,429aaf42d883a4d4:3,42aabb8079d52d37:0,42add445df42207c:1,42ae19e0fb3271bf:3,42b67e28beb96912:1,42b6a6a98e9530a4:1,42d3d9b70a5f587e:2,42d67b7cc0139116:0,42daaf971b566ddc:2,42e41534e3e0b06c:1,42ee1437d7551e9f:0,42f68d076730defa:1,42f96eec4a684728:1,42f9981827c12272:3,42fb4f5bdf7cc379:3,42fbb106b3887e7d:3,42fef1116f77db59:3,43083570dfd6ea34:1,4310ee0744ca01d4:0,431eeaa95a2377b0:1,431f4e942b482731:1,431fcde9868e4858:1,43200e59897b61aa:0,4326a41e0f900f94:1,4327f75d337f40f4:2,43292441c49d74fa:2,4329d3f2d3471b39:1,432f018bd9a055d2:2,433bd33eb3285392:1,433efdfa205315ac:1,4345a391b92eff67:3,434a0b30fb9e1fef:2,434a40bb710a2273:0,434b10f37626f6e9:2,4355eeffc1672076:2,4358fe8e3ae6fbf7:0,435b9513a5edca5c:2,435c43601f18c1de:2,436408621a84c49b:1,43643f49eb37c9b6:1,43769183650bd6f5:0,438008ed8808d56a:1,4380d3f3c9a72088:2,438384982c1e596b:0,438b4e4e8dd73ea4:1,438bae374ff49365:1,438c8bd5726cc317:1,438fdf485ad51f97:0,43a1419ae7973543:2,43a5a407e3b6a064:2,43ab6a7244f2da71:1,43acce9cded868ee:2,43af0d73c763021c:1,43bc8b250ef583dd:0,43bde7144ba8ab41:2,43bfab97f07e762e:3,43c00ffbfcc65ab8:1,43c1bb53805bad5d:0,43d23f2df5864b80:2,43da18c88a8a91c6:3,43dc034129f32807:0,43dd8f933c5c0096:0,43eefe24d7da8b1e:0,43f0352f35c33296:3,43f16456a2ef3c61:2,43f46cb95bf6fae4:3,43f4e0c2ce72e384:2,43fd55a8a66eb0b1:2,4400d91750e5d8f4:1,4407482823b7e64f:0,44096cd441f05aa6:3,440ec4f75e782f7f:2,44101765622db410:1,44140f69d6e3df21:0,44189c488e22a989:2,4419ad70c0d7e8f1:0,44256063a433593b:0,442a983ae9a50732:2,442c82e4b754d609:0,44386fb4f39e5a04:1,443c97b83931cd67:1,443d67be58a30c01:0,443e5d7f738d08f4:1,44499e8f8c899b71:1,444a77a0692001eb:1,4451f9e29439d112:1,44621a1dc5874c47:2,44672e0ffdbfe6aa:2,4469015f005bcba6:0,44734f0bcef1832f:2,4474c596a32c402e:3,447da53c63c44bae:1,447e20be794a1edd:1,448372b4dae8f116:2,4489ae91c60fa881:3,448d92072c396ff2:0,448fd33415137ac6:2,4491d088345ea902:0,449a357d46c411a7:0,44a0005d2faf5843:0,44a92ac7b8ed6bd5:0,44b8f689014b4f20:0,44c5a104defbecf2:0,44c6567b5396516d:1,44d76745c4b46010:1,44e653da14db36fe:0,44e7222af6593729:2,44e8df866c174b5e:2,44eabb5c4128313d:1,44f5af6c8278d592:1,44faa530abd2b587:1,44fbb35dcad2e413:2,44fd82e0150ce205:1,45034f844de1a800:2,451ff4e045e85da9:2,4523235c66758132:1,452653c7895caef2:1,452c096b23557bf4:0,45350c95e84eee5c:2,453d9fa474c81099:0,45422b210f4b77e4:1,45554c5cb0b147d6:1,455d4d5f8cbb6a44:0,45601ed2103565f6:3,45675db0109b53b1:2,4568e572b738b2ff:0,4574005039076850:1,457dc23ef28f60ca:1,457e6c02e6643d15:1,45806fa50958a297:1,45821c208c7740e7:0,45825521adfbf8ae:1,4586fe0f226bf535:2,458928c031c52ae7:1,458cc1ea05c5f09b:2,458d90bfaf651bab:1,4599b6b65bae0352:0,459bf3c0e3af59da:0,459d2c0bf7c61c66:2,45a9b87c291ec185:1,45b3980efe5db6ed:0,45bb81c4862f717f:1,45cbf43ab2556689:1,45ce271fb60978c4:3,45d0e4397e060a52:1,45dae5ef6260ac40:0,45ddede0641a0aa4:0,45eda985a1afe2e6:1,45f5ed53a88d834e:1,45fbf6c9bc4bee96:1,46022f4b0473f314:1,460d134ff5256d82:1,460e571e42781e39:2,4612d4ff24708a92:1,4619478f6fa8dba9:1,461fe959482ae31a:0,462308939ee5630e:0,46274d28b014174a:2,462bd7c17a95cc7e:1,463023d57eb703a9:1,4633c04cc90e18c2:0,463f0634a863d70c:1,463fa49e41ecf228:1,464556b12c0f7a10:1,464d7a0eb8f16b04:2,464fdc9ecab37b9f:2,465673507794c072:2,4658d07560dfda99:0,465bf9e3cbf41031:0,46700b6075fd286d:0,467ca16cececc9d5:0,467ff9df643159fd:2,46820cf259bd8457:1,4689f5579a76d400:0,46956f7aa40242cd:0,4695800a1c830883:0,469b9eaa79fb67f5:1,46a77e489e11ab74:3,46afd874cc57ff94:2,46b6c1edd677bad0:0,46c120d6255baa74:3,46c2b4d83fbafad3:2,46d125c8e4843a81:1,46d31e37d0394a62:0,46d584965a05af28:1,46da9fa785d0059c:0,46db6ec3cb698db4:2,46ec59ea00c167fa:1,46f20f60961f2f84:1,46f593d6c02e9dfa:1,46faa3dca5fda2a2:1,4701b6a2319556d3:1,4705af37ced2117b:0,47097d5a514b3380:0,470d912736f2c7f2:0,4716b0704deed027:2,4719477eaafc4582:1,47254deb1589a504:0,4733851043b6851a:3,47342ce264c216e5:0,473543e55971a51e:2,4737247f8142eb76:2,4739a04167f0e140:2,473cd7a8155b5816:0,473db49a0f0a0e5b:2,474059c5bf2891f7:3,4748a361ed3afd47:1,475e03bc0b4d86c0:0,4767bb2118ad69e9:1,476baa8b5dbbd197:3,477219d34d8098fe:1,47740e71e1e5a2a7:1,4778e740f8a3c307:1,477b4f02ba34bc61:0,477ce44ace719c9b:0,4781ac15a7a4da9f:3,4781d22f9da246a3:1,4782128fe5513d01:2,47847d62a19fd00c:2,4786434d1136b0c6:0,478d754fcec5a7eb:2,478de22ef78f30d4:3,479007dd66334e8a:3,47925524c9d7c8e3:1,47a1ad4e981aae74:1,47b0c31bade8e8b4:3,47b6bbe6d9a588ee:1,47ba617d4e54ed48:0,47bc8b8361eff177:2,47d2252a139c39ff:0,47d38619b75f6ac7:1,47d9b22a7067aa04:2,47daa42221eed332:1,47dfdac6e65bf34d:1,47e8b7b7bdfda2ce:1,47ea79d882ba9552:1,47ecee503ee0a582:3,47edb38679742aca:2,47f38b614832e203:0,48092e2ceaa17f92:0,4810919c62bf8527:0,4812ed7bce7d1756:0,481930e577ac9283:1,481a278279bfa427:1,4821225577d0d743:1,4826212536c0b766:0,482975835d205f76:1,482ca08046afe16d:0,482eb82a35903f00:2,482f2266cbd78c05:1,483807d478df289c:1,483941fc413143c1:1,483ce09ff4c13fe7:1,483ef06bf0d9ecea:0,4845787bdac6d081:0,4847c67028111fd1:0,484a515d8b48981c:2,485439214bf6b3c5:3,485744455bd8e5bf:2,486385348e76dfd6:0,4867214f1d329f34:3,4867a01d9c4afe86:1,48695e57d8c58752:1,486c0c446a98768e:0,4882d9e68bf5b225:3,48897f4b129976b4:1,48961b9de36e7447:0,48969929cffb4fb5:0,48971ecdaac79c83:1,489d2b92147b9aac:0,48a1b6d15b7fc61b:1,48a25b2855ed98c5:0,48a35f017666e718:1,48a66bc78fb3cf1f:0,48a7b42210a5a8cc:1,48a888f0e831ac6c:0,48a936da774c7028:1,48b2420950e43937:3,48bafcbf8d1d1ef7:3,48bd79e49c126d69:0,48c1587792c580f8:0,48c2bf76eced5f3a:1,48e0e0374d69356e:1,48f1ebe58d431eb0:2,48f547a3172e61fa:1,48f6a4e77ffab09e:0,48f6eb97f3c29726:1,48fa03e60e09e006:1,48fde0cbf3cfb72c:0,4917b397ec6424fe:1,491c69e6a8b1256a:0,491c82e0304b18a0:0,49239dc1139f5679:0,4932cb6bc4ce9310:2,4936454a1cab9baf:1,494f59087c1ec211:1,495b8e9d6f58fbae:2,495da3875199bbc5:1,4969bcc25b21e750:3,496f0f4e575b6235:3,4975292726ac6a15:3,497683c600ff3961:1,49782d9b659b3bc3:3,497bc79414f2848f:1,497ec6f13747790f:0,49800ae87ce3e8a3:2,49825cf1f1425f13:1,4992acc97aa6baaa:3,49987b2509b16615:3,49a4e663c1c1eab8:0,49a535a4f965170c:1,49aabb8950949164:2,49aade6d7bece45a:0,49b1ae7d08d75073:1,49b9acd59e7341eb:1,49be8a409d0ce74e:3,49cce2c3524c80fd:1,49cd1e3cec4df201:3,49cdacff9af99abc:0,49cf14c7b7053c66:2,49d39a36bd895e25:2,49d706c75f087ac4:1,49e0812fd94b8b07:0,49e80bdbc6498323:0,49e9ada67f1c4105:3,49eac19f9c5e92bf:2,49fc34f48ce2e08d:1,4a02d13bc7590b9b:2,4a03f63777ec4fb1:0,4a08d8a7e5adcf57:2,4a0f2c858baac073:0,4a119841b570841e:3,4a17b2007c724918:2,4a1a8e6e7da944ae:0,4a1cb1af05e3fc0f:0,4a229502fd24d9cb:1,4a2b578e2a211696:2,4a2bffb690198d98:3,4a2f062155a5d1bd:1,4a33ac0c4a05eed4:3,4a38d9c25a888562:0,4a3a123b1f2334fa:1,4a3c12303d4ac31e:2,4a3c8caf42cf658b:3,4a493bad75648da7:1,4a526df04d4d341b:1,4a53d050bde63797:2,4a5652d512380446:3,4a6291f13bdef97f:0,4a67f36c4dcb7b05:2,4a703f2c238848ca:1,4a7cb2a8a1037905:0,4a81257f81a3f170:1,4a82e30f78a600bb:2,4a869b2946795111:3,4a8801de2f42192c:2,4a8bbfccedc38dd1:1,4a8dedbe41a407d3:0,4a8fae7db6f54571:2,4aa3091663bd9e7f:3,4aa5025eced11bee:3,4aabd2457f3cc96c:1,4abb7c31fd7f6151:1,4abd0a1f8ef2386d:1,4ac469c06e699096:0,4ac7221f2f344e7c:2,4acb24d6c12c81ce:0,4acda9921fe89b86:3,4ad01c09920634d6:1,4ad5ae5f22d70949:3,4adb418b35162f79:2,4adeb05d248aa628:1,4ae57b75875b14d3:2,4ae5a6b4aab78296:3,4ae60562f891999c:1,4aeaa92a2130c86e:1,4aed3c5c3cb0f2d1:1,4af48d307b3133e2:0,4af5109df949a691:3,4af6b4470b7b4ff0:1,4afb58846de8e188:1,4b06a8c8e5e23484:3,4b07f6355fd2482e:1,4b0dffcc4ab007e6:1,4b1e6bdee22bb5ab:1,4b1f521258f40d94:1,4b1fb7e8e371d9bb:3,4b2cd4e4c303bb78:1,4b2fe84719441b51:2,4b338e5892cf0f4b:1,4b39a67e5a264693:0,4b47c890a612bb1d:0,4b5b0f0a27b5c291:2,4b5d4ce6e6b1c1c9:3,4b68ad711bb822ae:0,4b6f93f95dcf7f77:0,4b703c1592062ae3:1,4b70b04473c8b891:0,4b729dea00a363d8:0,4b784c0dfd2a9c56:0,4b795bd4d5f26c4e:0,4b7b45f3326091c7:2,4b7d66a4d0fb5b1f:1,4b8e0c28328c1473:1,4b959ad48c870a7a:1,4b97052b52ee738f:0,4b9cf70c1933cdef:0,4b9fe164d3fc9bb7:3,4ba732f27e6a6b94:1,4bad310f09866c05:1,4bb679f9071ddee1:1,4bbc6baf3491589b:2,4bbdd2bbbef2fa87:1,4bbde26f13e12029:1,4bcf3f02cabed14f:0,4bd0639b3c59f8d3:1,4bd876e2515e1b1e:0,4bd8950a972fbecf:0,4bdfd2f66b6ff44d:3,4bea6564fe7aba61:0,4befe58c6e623686:2,4bf1e4c72adc92d4:1,4bf3136a5cc98f8e:0,4bf37f5b4c9e2353:0,4bf842906e5e3b63:1,4bfeb292105e22c4:0,4c05975a85f0ce4b:1,4c1597fbc470985c:0,4c1bbedc030fe589:2,4c1c2b8ff3a2d35e:1,4c2c85f7e28485d4:0,4c3204dd5ec5f707:1,4c38bbc154d202ab:0,4c39235ae62d6a8d:0,4c39bab45888e431:1,4c3a85064b1f0d1b:2,4c3e6a5ab0c9ca58:0,4c3f6f2eb18c4102:0,4c3f85ccfd6935c6:2,4c3fefd1a05c1d4c:1,4c4bc12422259ed8:1,4c53deff46bd02f2:2,4c562265f5cd5911:1,4c5d8147ac81191f:1,4c66afd531f4f7f8:1,4c7b2a598139b7a3:0,4c86f535d3c7622b:1,4c8b896efd0a4619:3,4c8c960e2696f012:3,4c9756aa1b752c5e:3,4cb53f720ab37536:1,4cc22033533d2bf4:0,4cc4d5c0a06bc6bf:1,4cc8f9564ef3ce2c:3,4cd3081a4a6ddb74:0,4cd5d1d7b38ad137:1,4cd6b7858e8a311c:1,4cdb19144be47d03:0,4cddaadc260f2d09:2,4ce39c4ca691788c:1,4ce8860d3c46139c:3,4ce89e958117feae:0,4cec174832ba3c19:0,4cf37a66ed5c69bf:2,4cfa8e923fc89f39:0,4cffd37370bc9875:0,4d053da59147578a:0,4d060fd8049fa028:1,4d09dbf92ee5d677:0,4d10eae4ecc9a4fa:0,4d127bc4e3ef5f29:1,4d129b4f62fa497d:1,4d149108b657e74f:2,4d15809475a85621:1,4d16255514f1432d:0,4d1ea94e2313009f:1,4d2e12d1fd472aa3:1,4d2e64f366c753c9:1,4d2eeca184567e50:2,4d38b18fa7159919:2,4d3900b3dc05ce03:3,4d3a45148e1dd8fa:0,4d3a82109625cfbe:2,4d3ace3db2197432:0,4d43a0ea3d13e1f8:1,4d4fb2b9bdff876a:3,4d4ffb92e075298a:1,4d533b9a91118f7a:1,4d538837bbe1a779:2,4d53fd3f71fabbe7:2,4d55c9c0ab3f54a8:0,4d5bb0b4bdac20bd:0,4d60bbb279bc38ee:2,4d625bd4a1715b16:1,4d65cdd53ea8b1b7:1,4d70a37d551121d2:0,4d783967a77dd5d2:3,4d793141ec7e6e46:2,4d836898698756cf:3,4d87c72cca3e7ff8:2,4d91177563e2d929:2,4d9a0e98fe7a6eaa:1,4d9cec6ce2fa29e6:0,4d9feb80ffc00f02:1,4da29a7264069d1b:0,4da41be9eb760b16:1,4dab5ba7942a61c4:1,4dad50af6b6799a9:0,4db1971fe163edec:1,4db64d2818923cb6:3,4dbae9cd60430ba0:3,4dc3f92067bbb295:1,4dd510bc5758d3f0:2,4dd8cf2ecdfcf5b1:1,4ddf2b2fede60f39:1,4de6d2a17d4ef1f2:1,4de842e2576b6d59:0,4df485969fc816fe:2,4e0b04fb2f53a537:1,4e13c7541fa4d380:1,4e185da22c7ee684:1,4e227695b5995378:0,4e2a79d988ec2e16:2,4e2e1a7340ff59a9:2,4e2e9a01c69dd6de:2,4e2f0387d8eeb142:0,4e30be62752582d5:1,4e31d027a312e6ca:3,4e35ae46dd64ea40:2,4e3b22cfef55b9d0:1,4e3b67bf672df934:1,4e4653edcf5a7a78:2,4e46e90985db4623:2,4e480ad7802a301d:1,4e4bc30b76570958:0,4e55b27f7caa67a3:0,4e5a60edfc40ce15:0,4e5dfa4f8c460b21:1,4e60b12e0a9137e0:2,4e63e0ecc88bb55e:2,4e7d39a2557d83c3:3,4e80b4d2db44691a:2,4e8cb0ec124ccb62:3,4e8d8f33e1b50939:0,4e94250f2f2921b3:0,4ea431d75f200026:3,4ea8a4590e183845:0,4eab3438b7e13989:0,4eae6fa3131e6d22:2,4eb2e881fe2e9e6c:1,4ebbf648fb36557d:1,4ebc30fdf5bec555:1,4ebec8692324d31b:1,4ebfc6fc0c7964d9:1,4ecef6e9fcfed8c2:3,4ecf3760e93dab64:3,4ed039d6817cc326:1,4ee3582dc169a60a:0,4eee3f47405fe262:2,4ef1182785c3f754:1,4ef2eceafe257476:3,4ef3db9c65c501e9:1,4f01db2497071d28:0,4f029b65525a5b59:2,4f039f4aa072cfcd:0,4f0893960a4d5a44:2,4f08cf83a47a3134:2,4f0a86557cfd0c18:0,4f0f41b4e1693782:1,4f1298cd5700ae01:2,4f15d6dc5d8152be:1,4f162d6787b8c31a:0,4f1a10f43a8b193f:2,4f1dfeb8fc50950e:0,4f2be80275718fc3:1,4f3dcb3e4b74ec24:3,4f4a1c07a3a6e247:1,4f5a5a29df59f2c7:1,4f62c60568c2fc17:1,4f697f8915dc4a2b:2,4f6aef9fe80ca11e:2,4f7e0a51b8138ef7:3,4f81db4ea9925d89:1,4f88d66d8a914686:0,4f8b82174e80337b:1,4f91dc8b2a60abbc:3,4f953ce536743a24:0,4f955d892ce8577b:1,4fa05fd17f9cee79:3,4fad3b73712ee136:1,4faecb4ee6eb31a5:1,4faf7e0159f75e69:0,4fb30b337215cc90:1,4fb63014f3292811:2,4fb83c378cb1fa74:1,4fb9abcd574bbd7c:1,4fbb655d5af9ab9d:1,4fbdf70e7218ba20:1,4fbe7b3c28068d05:0,4fc294c6a100a99a:1,4fc852aa85ea9493:0,4fcb82eb26adcd34:1,4fd23a052bab4bd1:0,4fd96342947941b9:0,4fddb19fb90b7b29:0,4fe08fccacd0bf7c:2,4fe6b189eb72b316:0,4fe9e0ba0edf7025:3,4feb31379a714d0c:2,4feca65c9c2dd3e1:2,4ff0236285ff800f:2,4ff271bd95943a83:0,4ff2b249c4b68781:3,4ff397f65d35ffc9:2,4ff8fb8ff9bfc1c1:3,4ff90d3c1d2f8e85:1,4ffc47b465a6d533:0,4ffef0d5ca0021f4:0,500664ed8ecf97bd:3,500777387f9d7b08:3,5012196c65f6a355:0,5016a72a6deb1f4a:1,501baff8c7f94a36:1,501fa8b7e4c7bdb9:1,502a43909cfa72e0:0,502ba4f57160ecd3:0,5030b82dd2f38f94:1,503f07bb5a814bbb:1,50448b3bed5d32f1:0,504610728e08257a:1,504709b19d42320a:2,504a6a861c704dd5:1,504be10eeb382cc1:2,504e9dd6a6e9c006:1,50526015a7554ebd:0,5054061ecbd770ba:1,5057a52174fda8cb:0,505924c459c5a09b:0,5060aef4029c2443:0,5061f2873894b111:0,50649a934acae49c:3,5070bb5e503569e5:1,507bd6c5f868ce51:3,507da187206ee0b4:0,5081e8a7ab0e667f:1,50865d06de2d9501:2,508ea3dcb776f7a5:1,508ed3344c7b0f70:3,5090993e0f3ac5cd:3,5093762089ab8e11:0,509d7971e469eba9:0,509f544749c3ef42:2,50a220f6953850ca:0,50b3af9d06673a23:1,50b7d39f77a0efb6:2,50c518d571cf3329:3,50c57361b23b366d:1,50c5870442bff695:0,50c8ca04123fab30:0,50ca0e1beb635ecf:2,50d99dd7a4a7f7b9:3,50def832719fdf19:0,50e2f7acd763388d:1,50e3181c3765595a:0,50e7bb3b2b807f8e:0,50e94690dd72d504:0,50e9ed479cb7f8c7:3,50ee92ac423c5917:3,50eed1dc43ef8dc5:1,50f6fc00507d4f0c:0,50fc85e3a9b388d1:1,510202d0ef479465:3,5103f710e9fa31fe:1,510c7c5dc5405ddf:0,5115fd44a0f102bd:2,512281ee02b527a9:1,51236c248df53fb2:0,512574f741b969a0:0,512712c5b08f1d34:1,513252913194431f:2,513288691123a023:1,513868e7b83de795:3,5140d61a478919cc:1,51446587421d2360:1,5146611362e2ab84:2,5146bbe6534197e7:1,514f07d5b578677f:1,515386cfd43c245d:1,51541afa2d1883ec:0,51575f93cf331ae9:2,515f6f16e3a9c3a8:0,516469eced335e97:0,517fe314ca357d70:2,51852d53823ddf99:2,518547ecc2929470:2,51872414eb4e81f2:2,51933380a986190e:2,5193c40e0ad9fb3a:0,5193eb9cb2e33e0a:1,519dc0f9947509f7:2,51a85b0d9180b278:1,51ae3fc0cf46fb84:1,51b4c9cfcfb78c31:2,51b8eceef00e7a40:3,51b9232e7218d10d:3,51c0878501253ab5:3,51c8479755364b1b:2,51cd3f04ed7327ba:0,51d052d04ef0c858:2,51d5e6303c49dfa4:0,51de14017e017d62:0,51e24b9b4611f015:3,51e51883020dc291:3,51ea274dfeb6e47d:0,51ee0feff676c18a:0,51ee95513888c5e9:3,51f6e42807058787:0,51fb8d1b25b1fc0e:2,520084c495cccaf7:2,520b71ab89f4cf0d:1,521c7c42df08ad78:1,522e716ac863d4ef:0,522e78e1fb9ecddb:0,5231acf615ada6aa:2,523d5b658e308aa4:0,524184268ff0da31:0,5242a00d1362c422:1,524a2b6a534af3cc:2,524b71c25a0c554f:0,525ba78661a6d038:1,52635ac19531cef5:3,526b14b85b9a8ba4:0,526dddc0054226d0:0,52783704aa2a56f0:1,527cf21c9f989f91:1,5294e35a7363da85:3,529a052940446eaf:2,529ca7217a32f29c:3,529ffc72bb6aaf2a:1,52a7329c95433a19:2,52a7d8e96a7dc59c:1,52af901aa59eca34:3,52b329db629b0e3d:1,52b469edfe370405:0,52b8b26d2ae5343a:1,52bad1b1e64301a7:1,52bbd7c361b74c4f:2,52bd5274fc1727e4:1,52be14f74a7161cc:1,52c1af4198c63f24:0,52c2577718d9fc44:0,52c51d783305ea76:2,52c6bb66d80e391f:0,52cbe78a8051a9cf:3,52d25f8a3bfc660f:3,52d8c9eabe144c71:0,52e1f82d7868643d:1,52e9480a0ce78e11:1,52eb86121c616161:0,52f5aaee792de11b:0,52fae3d0f2b981fa:1,52fbc4bfb1a81f84:1,52fcff6966a4b73e:2,52fecdb6cfba23dd:0,5300f1b7982bd491:2,53061d178529fb27:1,5308abf0381442ed:1,5310629ec5eafde5:2,5315f46766f1116c:0,531940d0730d4c20:2,5320285da82a5a29:1,53256cfbfea770c1:1,5327b5f3d66de5d9:1,532c5821b9fbd85a:1,532f3d424c1e96bf:1,5332217497e1b7a6:2,533d984bc84fed6e:3,533f75d54fd7c397:1,534232b6adef463d:1,5346d18367480d13:1,534b5032f1dc6eb3:1,535283da046b23d0:0,5352992eb8e5f6f0:1,53599eb179d7229f:1,535c87013d2ce963:1,53664f23bf29654a:2,53665c4c0419a86d:1,536754c4e3b450aa:2,53675d4e29a36834:0,536a9420b1f93831:0,536f8666cfdc6481:0,5380a108b9ca0fd4:2,53969a2555e048d6:1,539a77a8ce61098b:1,539e1345f0de3809:0,53a93e6b4969e123:1,53aa49f4a6ce0b8c:3,53b48374e8b88101:1,53b95ad781c70440:1,53b97c5dc2626481:2,53bd794b2c1e097b:0,53cac658d7a262ce:0,53cc966f63b01405:3,53d28f42b4ab9078:0,53d9f02745e7db07:1,53e0219e3e327b76:3,53e61d611376be8b:2,53f693136e80ebc4:1,53f7c56852f4e82d:1,53fbc74ca38dfdf6:1,5401e16ba69508a9:2,5402dc5c3c419735:1,540754b015446bff:1,540b756d2151c3b2:1,540c0ba40b5fa13c:0,540c5e76c12211e6:0,540c89e723f5a81c:0,540d87233f1b7fd3:0,540f065dfe062e53:1,541134314136cb86:0,5427b031871440a8:2,542b09bf22344c93:2,542b783ddb43c7e1:1,5431b8e66a39d781:1,54327ebf7e6fc06d:3,5432f4db214031b5:1,543655342f2b67ff:1,543a99e219bd8324:1,5443d25fb8281797:2,544902d0e560c848:0,544da65dfaceb01e:0,5450d1c3755cd06d:2,545f9b06a1462690:2,5463c2cd141459ed:1,5467a0ed9e1c0000:2,5468a076c4af0267:2,546bcbf62013565d:1,546e6fc7cf99b2ed:1,54721af5c4d306a7:2,547258c2075bf500:3,5475f418d23d586c:1,547d89faca3f9a3d:3,5482b7de8610517d:1,548648c110446c34:0,548960b6e9439c7f:2,54908f7c20afeb74:1,5498dfa35063c9c4:0,549d1a4bfd3f72db:1,54a532c27ad610fd:1,54ace1b70ab548cc:3,54ad598f496ece8b:3,54b1030f317216e2:2,54b396bb10b7dbfb:0,54b58b837cb504b8:2,54bba554283eba26:2,54c492a31a00617a:1,54c552fe32f86b1d:0,54d08476ee621441:1,54da7522a7e48884:1,54dd0873c185f4ca:1,54e44739db295e56:1,54e5fdaad48189f3:0,54e6651ecdf93c90:2,54e7b792bd351e94:0,54e83653d9d6eb20:1,54ee76eebd27a5e6:3,54f3dc2862a7f665:1,55055e34bf33ce62:1,550662a282466136:1,550f32066ca39255:0,55274e28b67d3dfa:2,553339e8d88fb013:0,55375947b9a0dfa4:1,553b949f6d2f1026:1,5541d252a2bc1e2b:1,554272b30ebb0676:0,554416fc65f2ec7d:1,554ceee03afafe90:1,554dfe48bd8225c3:1,555ca93ed36be520:1,555d09543bdcbdf8:0,555f8d8ebb15feea:3,5564a2ceb1b7ff99:2,5566e5bc44246d98:0,5568439385e6ec88:1,5577ec613580d52c:0,557a87ac0fecf43e:1,557ee862d4609c2a:2,55859934121b63f1:1,5585dba5810a96fa:0,558fec0894765046:1,558ff484a4b33be4:3,55907befdfc6add3:1,55a1dc515987ed33:3,55ae53bc0a5c4362:3,55aec08e4dd64d59:3,55af5215c75d9763:0,55b0c1a35ffb17bd:1,55bfbd9e63fb0362:1,55c76eed898dcf41:2,55d57077a4b13e92:1,55d6a2d253957fd8:1,55d78a85a42fddcc:0,55d97786d7966b82:1,55db62437af55387:1,55f0ab35f69baa57:3,55f412b9b2c0fc42:3,55f50f23338a2883:2,55f9868bdc26ee59:0,55fa5433b5ff846f:0,5600aa9338cb71c8:2,5600f77a7e46519c:2,5605bfe0999679a0:0,56091ca091b84160:2,562223a801c44bb4:1,5623694c3b827691:3,5624a0bd4c4e80a2:2,5628396858dd56e2:0,562a47df6869bf00:2,563074b3d2f64265:0,5641c955429e449a:3,5647c8d6feb2ca59:3,566103e108ae55cb:0,5663572dabcbf17c:1,5666a4342ea5ce83:0,5669aa26f4056fb3:1,5670e6dc111b1c7a:0,567b3d3862e858ca:2,567e1e9c8c93711a:1,56831a6de15f0d92:0,5686c279a7fc3811:3,5693e1b9224cf431:0,56999eb8b4b0cbed:0,569e8a22d06fc08b:2,56a4683e2ba6f227:3,56a659fc84faacd0:1,56a957322f5f9548:0,56b92e54b67989f7:2,56b9708b44b4ae4f:1,56ba802e3b555aae:0,56bb82b7f61132a4:1,56bdbb6600b2243f:1,56c0f4d992e81914:1,56c0f9487f40951d:3,56c14443e273cb40:3,56cae1e0fa4087d0:1,56cdfcad63deb1aa:1,56d6aaba598d3d9e:0,56d8e5653455af6d:0,56d9116d8f250d47:1,56f8878e0bb79a1c:3,56feb3ff649bc6a0:0,5701937317bf489c:2,5707ac8e9df20f3f:3,5709e35b096bdd07:1,57125f5efddb406a:0,57157157f1551ef5:1,5718da6dbb4d41fd:1,571bacaa75dc5fc5:0,5738836ffbdc540b:0,573cb2552f75f198:1,574834a454a61f83:1,574b9a438d948fbb:2,574f5f9ae0ea77e6:1,57566f30f9a1a7b8:3,576be123b89369a1:0,5778c6ee76a13c24:1,5787002b152e15d0:1,5793bef28f0b9242:2,579416ba61e70c9c:0,579742baafb41d99:2,579c587e38db1961:1,579fa301f617fcdc:1,57a4b43443eb492f:2,57a821cb80c53447:0,57ac678f8a4a1c16:1,57bb7d619035b7ff:1,57bd43b6fecd6658:1,57bd9a85e433246b:1,57d781823cb5fda0:1,57d9e3df4c6a002e:1,57dac6515db97e55:2,57e8397e03a0a456:0,57f5695faae451d0:0,580752b2b99742a1:1,58079a255c0fda45:3,5808e301e065357e:1,581389828401d2d5:1,5813f6a24948995f:3,581c274c48540ed7:0,581dda91132f2bea:1,5821163906776856:0,582974ef7282c504:1,582a27ca0f141bb8:2,582de538eb5dc1d0:3,582f52d65361266c:1,582f58e2a2784707:1,58324bbf48189091:1,58539e4f40afaccf:1,58540e0bc673a6dd:0,5856357e9db69c5d:1,585775641fe4c58f:1,585ead2ca8584952:1,5862a9a048d5efb0:2,586729ca652a9d48:3,586f40ce63fbadc8:1,58710a5579183a04:3,587ec4ee999f2ecf:2,5883af5ae99199d8:0,588422c21b7b4064:1,588cec281252203c:1,5893df2e5e2b3581:0,589a924b01c6788d:3,58a16ee68a9c4336:2,58a1911ab0813a2e:3,58aa04b5c42a9472:1,58b4b74e4b3a2fbd:2,58b6333e9e3ff97f:1,58bf484db3527194:2,58c156dba6527a9a:0,58d59e24748924db:1,58d826ceb50cb7c8:2,58d8d59416c350fc:0,58dc3db674f752ef:0,58e763ebeb251a8f:0,58ec3423d6e822df:2,58f0a12f61393e9f:1,59011deb1161c770:0,590782a297bec7e5:1,590b9cb45f1bbc37:3,590fed8899ba5d4a:0,591805e9a4aab2d9:1,591a3147bd2e4e9d:2,591acae935c39957:2,59205c672aee7b36:1,59250353eaccff27:3,59280d5a2174aa14:0,592c9ed2d1f55940:0,592fa411a0f4ffad:1,59386f35ba64e93d:2,59395eb04073599d:0,593a4324cdaf228d:3,59407cf6509d070a:0,59419519cf88bc2a:3,59477b2ddce2eb00:0,595550c16951aa50:0,595cbd1e3a42ad26:1,59656dd16a48f538:1,59819aa6f2b94505:3,598c0d33261f9940:2,598c8b54c94d5127:3,598ce577e394507f:3,5995f0d7bc7547b5:1,5996edda0a71f1a0:0,599b605965778e2e:0,599fa83ae7a433fc:0,59a469c43341ca59:1,59a538cd37731b94:1,59afed894f0c94be:1,59b28b2b1d75dc83:1,59bb96dcc8e71d0c:0,59bd385f5357ffd0:1,59c60f986422b5ed:0,59c6260a435e78d9:1,59c70dc4b3eac9f6:1,59ce7352990cd13e:1,59d1098547426b4b:3,59d597b10694349f:2,59d5dbdddbfef09b:0,59dfcb4e44401668:0,59f72f35089f09c5:3,5a0d79bd87989f0d:1,5a0e5077aa0c5cdc:1,5a18b8246a6f80e4:0,5a1be907c8d04aec:1,5a2115169f015f0e:0,5a22241185ef760e:1,5a32ad500c0b8efe:3,5a35b9af50e8e023:2,5a369718ba597f44:0,5a371ff1a8a3998f:1,5a3a082bad430097:1,5a3ec061818a0ff0:1,5a403ed09b25e6e6:1,5a542dd149b432ba:2,5a5a943653f68ab6:0,5a5e10da7c0ee810:1,5a73993a82da8e67:2,5a74e092fae8d852:1,5a75603fa4fec3f3:0,5a87f5782e817931:1,5a8c4a3692d3c779:1,5a9261dc9be68621:0,5a93257ec1ec0c14:1,5a9da4c3ab4becbe:3,5aa1c8860f5e4f39:3,5aa217c7d3a9e62f:0,5aa4504f3d23a3d4:1,5ab1e3e02b80659f:2,5ab246c1a000d52a:1,5ab455a1d33eb9d7:1,5ab4a61828e7b493:3,5abc0315be469684:0,5abde37c1b29bbde:1,5ac23cb8e0d5dd3d:3,5acb11529ad528d1:2,5ad867a6bd85e503:1,5ae4927ef784746b:0,5ae5d2d98ae4b340:1,5af1c89f24c449f4:0,5af37d0108a81153:0,5af4f04702757f71:0,5af5ca374da21988:3,5afaec17bf546ae9:2,5afedf253e163126:2,5b0a4018b50e292f:1,5b0ab0e050253607:0,5b13c368e795199e:1,5b140fa55a1f7977:1,5b1ceb89659d67bd:1,5b2031f82a661232:0,5b25c4f6f0360f53:0,5b29ee430f4f44c3:0,5b2ea34eb4cfe715:0,5b39cb2bd05e7d2d:2,5b3b725c32bd82c2:0,5b3c3657daaa33c1:0,5b3c69fba23983d5:2,5b45e1c2ebf17bd4:0,5b48064a876f9147:0,5b49aa3b06e8cdf4:2,5b4b08228f0419a1:0,5b4ebe36546c215e:1,5b569409119edaa1:0,5b628c1c965932c0:0,5b680a9d597384b6:0,5b7aa6c67b3be635:2,5b7cc9910ccc1fad:1,5b7cd896a31cfdf3:1,5b82386bb7a8e977:1,5b9cd68fdff80cca:2,5ba92e784ea25d9a:3,5ba9e7c56335d4d2:1,5bb6d032e2a30f07:1,5bba5b6ee798f5fb:0,5bbe7c3455b33eff:1,5bc16e467ae8ebac:0,5bc4523c5ba559c7:2,5bc906ccdc44e073:2,5bd235d2d0af8836:1,5bdd3e3e0287625d:1,5bdd4e994cf17262:0,5be2c0697a524eb1:2,5be38991e1f7cc9d:1,5beb1feb43fcafca:0,5beff31e79a41369:1,5bf5669d94881f62:0,5c0ace157c5bc907:0,5c1053e34e8a0b38:1,5c170abfb46d92be:2,5c1768b0e1736745:1,5c190010ba99eb77:1,5c22d74a4a83e66d:1,5c24f876d385a06d:1,5c2627fb82041a3c:3,5c28627fd030c603:0,5c2abae1eb5e21db:3,5c32704b014e53ec:3,5c374e81a32f8f04:2,5c4a51434ac81857:1,5c592ddf0606c6ec:0,5c5bf3e135ee7e9d:1,5c5c6388176a0654:1,5c62b2af2599faa0:0,5c6661264d465790:1,5c6f0c7acf6180ee:2,5c743a6fdef8a6c5:0,5c7488fa3178424c:0,5c7638ccd9a205fc:3,5c76e7fc5368bcba:1,5c77e6fa638e7934:2,5c78895b443764a5:1,5c78c06d22db3801:1,5c7d1ade346f87ce:0,5c7e36f45eb05645:1,5c82fad1eb90e2e4:0,5c8634020f4402ea:3,5c8648dde3aab53f:2,5c8ded14447969a7:0,5c92770d19bcd75a:1,5c96c436ed6a4d5e:3,5ca9a6b7b9137ed8:1,5cae26e51e6a09c2:0,5cb702a25ddcab68:2,5ccbf5d7c4550960:1,5cd1cb9e86bc95c2:2,5cd4df088025f047:2,5cda87ec9da68bf8:1,5cdb4b878172ea22:0,5cdc3f1d34188b69:2,5ce041107d4ecf82:3,5ce1ed90f869a66c:0,5ce8c9be2736be78:0,5ce921167e7d3417:3,5ce9388133571964:0,5ce9d92287d94660:0,5cea93a7e9048fa6:0,5cf4310e0f8ba31f:1,5cf83fc790361b21:1,5cf97bef547293d2:1,5cfcfa3e84874ff0:1,5cfdf4a4a0dae788:1,5cfe8574b8911681:3,5d07d332a7e7e092:1,5d0dd0b954680fe6:3,5d1165cb84135320:0,5d125e10019f7d7a:2,5d1535153e7ca259:3,5d18425a22211a6a:3,5d195e84b1849409:0,5d1ae3545254a9e4:0,5d25f3a3ce654ce6:1,5d26fcc4bc723b7f:0,5d34b4ccd8e24df6:0,5d36c6ae02982702:3,5d3e3a830a85e281:0,5d3f41189ce38f35:1,5d412881a5ac08e8:2,5d4273371db37953:2,5d4785812608efe8:0,5d47cb70f171e220:2,5d47e3c7f61db536:1,5d4a57ca250aa3d6:3,5d4b121b1b283911:0,5d5ee1d5b9d3e0e1:3,5d6229c8196e5091:2,5d7ee22dfbb80faf:3,5d803b45f0a0a780:1,5d846a8c90708b1b:2,5d999c18a85e4044:1,5da0bb1ec626fe90:0,5da1b51cd18234e5:1,5da30e141763cbb9:1,5da531d65e3e58ad:2,5da8b810b64b3161:0,5db5eae8f8017e4a:2,5db9f5b7d834a97c:1,5dbd43b8fe668aec:1,5dc14d53cf35c29a:3,5dc839e030dcf88b:0,5dca05db2eaca062:1,5dd47c40a100ee5c:1,5dd4c6ecb04dd1eb:0,5de10065f4161797:0,5de14fad6cd4a697:2,5de6b9185028f586:1,5de8659cd6ed9c6f:0,5de8ad2e7d88805c:2,5deba38cff764470:0,5debe0d15ad3602d:1,5df755a65d28bb94:1,5dfdac06366bb160:2,5dfe8ad9c18e1b89:3,5dfea5b4c0d219b1:0,5dff80a2d9ecd158:2,5e082595ac0d8aa6:1,5e0d072d7cd19c1f:1,5e121339c7b4e09f:0,5e13728eda0c6358:0,5e16bf7fa35092d6:2,5e336bd9fe39f94c:2,5e37a3debed1052d:2,5e428e4c592777ec:1,5e5d947c5cc89a3a:1,5e636a78edc85877:1,5e794c5d9ee49c20:1,5e80a9e8c3d418f4:3,5e8370903deb0061:2,5e88155332973e99:1,5e9406739bc98f20:2,5e966cc29faa8137:1,5e9780bd5c94e0f7:3,5e9cf2e442d52fc2:0,5e9ff842d161ceb4:3,5ea3dd7f550d165b:1,5ea56080af8c5920:1,5ea9080844416db2:0,5eafec8ace0557b7:0,5ec2de8b024895bf:2,5ec843a53cbc094e:1,5eceb82a83ed3f82:0,5ed03015da718b0b:0,5ed6bf0fe35f28de:1,5ed936e3d7f3f7d9:0,5ee428c9ecec9503:1,5eea0363ba93fee3:0,5ef174dadb09f7a2:0,5ef6cd18e0ec2e4b:3,5efc7744ce54e3c2:2,5f04ab48f4de1e5f:0,5f058d4169ab9853:1,5f09898f7e636c52:2,5f0df6d6166654ef:3,5f0ed9ca36d5b607:1,5f1fdc477fd49372:1,5f23889bd932f691:1,5f23b2c8009e0d11:0,5f26c0fe24ca7197:1,5f271087a2dd57ec:2,5f27988a1227bfc1:1,5f29b2b06f7bca86:2,5f2d952866670962:2,5f34937e8060d227:1,5f3c749ed6d5ccb5:2,5f46625260da958a:0,5f5263ec574163b0:1,5f551ea10d172c8d:3,5f5be4e71314e717:0,5f5c9e51854aea81:1,5f5e015cfe7b6fda:1,5f6382bd22a345ac:3,5f711eba8926413b:1,5f736fafd729cbcb:3,5f775bf599d027ac:2,5f7c115b4b6077ae:2,5f7c2ec443d062f1:1,5f81263a51dbe89b:3,5f82cc51de3ffa10:1,5f8b4760973aec94:0,5f8e5537b526a567:1,5f9ec880cccea154:0,5fa32a27c5aed0b6:1,5fa52864351c78d4:1,5fa60bc90b817538:1,5facaf0006c51859:1,5fb0d1ace96bee3c:0,5fb45adc7105db1a:3,5fb5b60c49d92e13:1,5fb85b3b0f1e2739:1,5fb9e39ca5dea206:3,5fbe4bf281f1b3a7:2,5fbf920f21cd6909:1,5fc7e38611528a4e:2,5fc81ce46c4ca550:1,5fc96dc821eac56f:0,5fdb8486ab3154bc:0,5fde006b25776d6e:1,5fde156001374d96:1,5fe0d23ea3398235:1,5fe1e38ce6641b41:0,5fe2a9256d8d088e:0,5fecb0cbbac5e85c:0,5ff0bfb8739695bc:0,5ffae3a12e97816a:1,6008b00240fa1e49:2,6011e8d4ebee8ae9:2,6014505f70662aad:0,601b0a5f14ca7ead:0,601d5843e1185ebb:2,6025ee2ee06d0092:2,6028cc363bd7cb23:0,602a2fa08c2f1d92:3,602dfca24b2c1fc6:1,6038b13d787af6ce:1,603d82d13aec46f4:1,605091fd7e611468:0,605a14d8ea9bb2a6:3,605a76863e2bae11:0,606ea3d339639e70:3,607be02503317e1d:1,607c1387200adee1:3,607c5b884b6144ad:1,6085ad57091fcf6e:0,60914a900ff43638:1,6097af8e7d8fda12:1,609c45b2c378891d:0,60a1775bad1a61e4:0,60a6095e7f672646:2,60af754517456b74:1,60b1a32c582fb421:1,60b40c8144189560:2,60b8fb55a78d9dd2:3,60b9ead32728ec41:0,60bd2adbe326b7f7:1,60bfa8eea236d87b:0,60c7be8fd6a1a1b5:0,60c9fa96d333920b:0,60db6eb80fd26fa3:0,60dd959608e048e3:0,60ddc7cc76f9cec9:1,60de4c439147260b:2,60e14bb6208dd33d:2,60e5a24f2495963a:1,60ec4bd7bb773c25:0,60edad4846a4e5f6:3,60ee19d2a10a0a3f:3,60f676d9bf260a24:0,60fe0dd6f98188fd:0,60ff2c2a53c85cdc:0,61066f00d03397a5:2,610efb525887be3c:1,611373034deb765f:1,6113f5abe2f1ff53:0,6114f85f7158ef9f:0,61204a574ce2e403:3,6128059722f236c9:1,612d534eca8fc022:1,612f6ff77a8ba4c8:2,6134606b8e1f2f5d:1,6135a1b2c7096b90:3,613c3d359e305d33:2,6142720d064d08d6:2,6147fad52c677e2a:3,6151e56295d34b86:2,6155c796a35ed672:1,615dce00791377e2:1,61681406c6471edf:2,616f9b689935c9f5:1,617d62367783419c:0,617fec4d77a8d860:3,618995ec6c427aa0:1,61983eeef26d08e3:3,61a427ef2ef427a4:1,61a904322d9b5a89:1,61aa288966f757dd:0,61ab8d69cb16aced:2,61acdd5bd3a66628:0,61b75f3bca7edf8b:0,61b82c05c0caecc3:1,61bba80e0185e5e7:3,61c22e9601596b39:0,61c8ca9c4093f3a1:3,61d631366c5fa467:1,61d8d626913cd84c:1,61db4ed3c116297b:1,61dee15f6086c08f:1,61df987df10bdb45:1,61e7eea084a5c7f4:1,61f65f24dc073e3e:0,61f88da4562a69b9:3,6200fb091a877c65:2,6209e87a873acfdc:0,620be5a9852662a9:2,6211382791759d24:1,625089083d03ecc1:1,6250d8befc3a4fd4:3,6252779f5502df55:0,62603e3ff928b5b3:2,626151a395b84f15:1,6269831a2c05d55f:3,6269f00c38bbdc22:0,626a9236d43b20bf:0,626c38fd6049decd:0,627910098a60d0e5:0,6282a69ee89f8359:1,628d52c9d4843852:0,62943191b35fa73d:3,629b6087ce3c77e1:2,62a07b9f21fdb98d:0,62a26abfd6457ab4:2,62ad158e798b88a2:0,62b4513b6694e5a6:0,62b514b2e56e5ad9:0,62b76e23500cedeb:3,62b7d92aecba399a:1,62bbec5cb90f0ba2:3,62bdccfce3666d93:0,62c073c5c16cb80f:1,62cb5977129ba230:1,62d24259e6b0cd45:1,62d42b103fec6f58:0,62dec2919543902c:1,62e91c9e76388f40:1,62ea791a252658ab:3,62ec68d479612530:0,62f99482c48c3e44:0,62fab3a8a4921764:1,62fffe3ddf13efd9:0,630045d5d70ea23a:1,6308d15b4c6f1cc0:0,630c37bf4ab8cece:3,63103d6a0b7f2ea6:0,631098963b6e2e65:0,6313a3552536c0bc:1,632101c041bc5f03:1,632718d2ec22f868:2,6327ed2d9e6aa4a9:2,632c700fe4551eaf:0,632c72efeb64f364:0,633440daed01f7b8:1,63372dec9fed029c:0,634894f47cdbeddc:3,634968b2f733c9e4:3,63528d725e0db1a1:0,635768ee0832e7f4:0,6360c12f03c10104:2,6363c04185ae23ae:1,637660d22f9b555c:2,63786f662a60feac:1,637fdad14dd80db0:1,638621d9208a210f:0,63946565068fe893:2,6395d3e9888f4e16:3,639cb42fe9f151c1:2,639e120b8693b479:0,63a3935c3b66fe76:3,63a6ce87cd9cd198:0,63a70d8426a17499:0,63a97ca99b2985b2:0,63b675b510ba63c8:2,63b882769e795647:2,63c02928629a15b9:2,63c8aa4ee2b6ca8d:2,63cc6f25f7cb8905:3,63d62b14519b0404:0,63dc6b49a89b6584:1,63dfde907f9878e2:1,63e651a0750c77ea:1,63e6e0e6106feedb:1,63e8b90f0c6f3156:3,63eb20f66671b5a0:1,63ed4ee65cb911d8:2,63f0c76011ae0767:0,63f74226c1d6994f:3,63fc282d45b45785:1,6403d7cb5aaa3f2f:3,640a1fbb97807e45:0,640b101ffe6a6882:1,6413045dde80ec1c:0,6423780840a1291f:0,6424751c6b3946b4:0,6425252c85108e85:1,642526fa92aca1ab:1,642824ebad501b61:2,642abb8959fe5de2:2,644e73526b060671:1,6454ed0a921e90f9:2,646091abbd930765:3,6461af3bdb8748e9:2,646573c366951025:2,646735613524773e:1,646944aae7e9b81e:2,6471f4184ea20851:1,6479c54194c71ffe:1,647ad0af7be81aac:1,64806b1beac61c9b:1,6480dc384c85151d:2,6482b66ce41fd2b8:3,6484622a86fe7a4f:1,648e0eef3913d6b9:2,648eef4e38eb1196:1,649d90121e39067f:0,64a7a83efb4fb1ec:2,64ac6e89ed03063b:1,64ae687a9807e898:1,64afc162e8c38642:2,64c2f067e8af8369:0,64c6dcb10d19a408:1,64c702e2ce41890e:1,64c7dffe1738316d:3,64c92061cecea887:0,64ce5b892c36e5f1:1,64d05b9f9352a42e:0,64d3df09040ed1d4:3,64d516c95db12ae3:1,64d68d7f65747e8b:0,64dbf4e4c46b93c4:3,64df0e335d5a7d2b:1,64e1efd90a84d2b3:1,64fd5f488d2c1745:1,650e459efbe243bb:0,6515bf7a42ba6b09:3,6515fb6e136926b7:3,6519f174ca27b205:3,651ee8565025708f:0,652a1d8b1b5adaf6:3,6538791ad4948594:0,6539bdf485988e00:0,653bdb8ea2b3a521:0,65424a3c577bb5f4:2,654e106d2c9f9b63:0,654ed64fddd03897:3,655f2bcf9a9717ac:3,6565c807e0db200e:1,656ef40b68bce2dc:2,6571185455bbe147:0,6571a1572f552135:0,65763853df132ab1:0,657ad4d6e404f203:1,658805af358fb58b:0,659382f69600c296:1,6595c052487b6565:1,659d74e78070815e:1,65a777bef99a622f:1,65aca3e9808ff84e:1,65cf6066767f2ef2:1,65d002580363c4b6:2,65d8f40769c753ca:1,65d9c7a78b40e0a0:2,65e833c1c93fbbee:0,65eb5f11ff4508f1:2,65ee9b90003fbcfc:0,65fb59fd82efe5ec:0,6607c31c878db9ba:0,660d304ae7eecb40:3,661861d5f740fb9b:0,661a77e5ed561fff:1,661b8b6665adc9ca:2,6631a6f0e3f10bcf:1,663251695cda848b:1,66340e6b879d1b8a:3,66379155426c5f18:1,6639b76b6081b826:0,663b7c07f030fdd5:0,663d8d4c4759e201:2,664a5e8bdf70d1b1:1,665ce9fadaa0c77c:0,665d8efa5258087d:3,6665d560e5b894b3:0,66661b082c9e6c15:0,66699592affb000b:1,6673a39c0b1af038:3,667707067fe7ab65:3,667825a7f36c3014:1,66782b8af210e090:3,668870fd44a37f87:1,669a4935b8dd889a:3,669a7bc3ba83f8d8:0,669d153c4c040f79:1,66b1daa3ad532af7:3,66b8054a172bc7e6:0,66c054e84b24622b:3,66c6186a48264cbc:0,66c7f19d2535d53e:2,66caf82a3583bff4:1,66d2d926e1c71ed2:0,66dcd6a0e23a0714:0,66e43ae01aefc665:0,66e78001ef38e599:1,66e87635a9b61365:0,66e9fb0a5453156a:2,66f24419c0ee7f49:1,66f547c95b432dca:1,66f9809a72e43486:1,66fa818a47f41088:2,66facd80bb9b7b43:1,66fae916ab01b861:1,66fd150c6b831fd9:1,6709276e643f3f1f:0,6713203546319fdd:0,671b048bebee2705:2,67327bfa021e7435:3,6732888e0fdd95ae:3,6732a58ce1efb1f1:0,673743c2a3c56489:1,6737889e6c49b4c5:1,673a2670a587d93f:2,67421a0adfee46fb:1,6744ae860186f3f2:0,67453cfa15eb6069:1,6750332c646b0c42:1,6750fbfa39bdbe81:0,6751875f90566a37:3,675fbca740f1e3e7:2,6765af3699dea01a:1,676b13e4dac999c5:1,676be5bc70250f4e:3,67710568762b44c3:3,6775bb08ae48d519:1,677ac7dedc870ce6:3,677bc557338cebb7:1,677e5cac1f42f7be:3,6781b204d78a8db6:0,6781bf2822d77084:3,678a44d646206193:0,678f7b5be8b0ed20:3,6795b2f180ca50b7:0,6796ff6f6acab2ae:3,679d5a9398a988c1:1,67a1bcc002ff7139:1,67a300bf489d9d0b:2,67a6a0c245ad53cf:2,67aa0e25084d4668:2,67ab6d2afca678e5:0,67bb9c07798d20d1:0,67cb80598581ff24:0,67df68d13a6a6dc4:2,67ec34a870621f4d:3,67eea42f8d1db38c:2,67f69aad0cb24102:0,67fed6e0419ea012:3,680ecd03d4dce58a:3,6819ef59de70f4f3:2,681a575b88352bca:1,681a76d6f969f483:1,681afbd4c9185278:2,681ff02290438ae5:1,682189de38765926:1,68247bbdc760028f:2,68249afdfd14b0cf:1,6825e17a6eaf591f:1,682d0237c187fab8:1,682daba443c672a2:0,6833e0cf70dc0903:0,683ae8862260d7ae:0,683c5be07c7cb6ce:3,683c817da88b2ab7:2,683f5af6c2735abb:1,6843d63c88a97586:3,6846572337389c0f:0,68597302b51cb2a9:0,685b3c11ba6cf9e8:2,6878ccedecf3b296:2,687951df329f62e7:1,6880cbc0f6aab5f4:0,68835b8f3a821428:2,6897d3fbf5e5f956:2,689d6bbb1aac4474:1,689e768a519f4b3c:2,68a10df8463909ac:2,68a26dfc2f84ffda:2,68a69f8694edcd67:2,68bbb0cbf71e79c4:3,68bdd1802c001943:1,68ca8c565b1c1b33:1,68d0099a6a747834:0,68d7a2921b444735:1,68df9fb72bf09b82:0,68e2fd77d839f3e4:0,68e316f71515b013:2,68ed4e5e86746102:0,68f38e855da30fe6:0,68f6e09397c971f6:1,68f7724008f05dd0:1,690500299a9277da:0,6907739cb6d62723:3,69084c5db99d8b13:1,6913f56207f00e4b:0,691739207b2ce69b:2,691bf0fa049c5a98:0,691d051306148abe:3,6927f45171154d0a:1,692f476bf1afac40:0,6936406c19fa1190:1,693859cfed5cdb30:1,693b71a224e0b26b:2,6942676760c606af:1,6946a91e6e9c9e74:1,694fab85de265675:2,695e9e28d58a3a4d:0,69714861a879c98f:0,6973d3ada861c5fc:0,69769ddbab56afc9:2,697a99f0d0e62353:0,69811cd5c6e3a977:0,698243990dd54624:0,698473c129beccd2:0,69872a25492f5a19:1,698c0a81ca038a61:1,69909db24770e1aa:2,699794b059fd2404:1,699908798a370a09:1,699cc5541b37206b:1,69a52a5fe021a8da:0,69a9d53331fe24cb:2,69b24187bd0777ac:2,69b491bf5fb84a90:1,69b78a3a6eda2aa0:2,69ba0dcba8707f00:3,69c5e3b1724f0bff:0,69c6cd796474d69d:2,69d11eef0bb65b96:1,69d37049ddaba044:0,69d49c0ea1cf874d:1,69d61dc62cac706c:1,69d916bb56a422c7:2,69e484b2012383f1:1,69ed0b67914e4d61:0,69f661677dff9d59:1,6a0fbce753423be8:1,6a13ce3931a01eb4:1,6a1b9dc1770f710f:1,6a2b5dc47259ad73:0,6a2f3c0fa9501482:3,6a31e31c61de9bf8:0,6a340ec8b40f3b80:0,6a3e500cc24baeac:1,6a418701f838501a:2,6a4332b3ab079b9a:1,6a47de4e42067766:1,6a4f64ff7be73e8a:1,6a5353f5e635acff:0,6a5816c1bf331fdf:1,6a5d1fcebb96ee5a:0,6a5dd55bf5e16b21:1,6a5f1d6c452f3050:1,6a5f301e64259ea8:1,6a6069fd9ba6e642:1,6a6736b7ba66d0ba:0,6a79604bc71909d8:1,6a882222432677e7:0,6a98dad0ad3ab7d7:0,6a9b5e426dd21d61:1,6aa9a78737daec84:2,6abc3baccf3cc010:2,6abc494503e69a01:0,6abc6c9882bb8ba2:1,6abf44ee91eb651e:1,6ac5a70422ea4325:1,6ac8974177dc18ae:1,6acb97013155bc4e:0,6acdd798aa1ab167:0,6ad0e97e2c65c4b4:3,6ad726e2e97c9066:3,6ada26049fb5d1c4:2,6adc8e5bd068407f:1,6ade6d8af2b6fb88:1,6adf882d3630cd9e:2,6aef51860e5923a3:0,6af56e96410fb308:1,6afe65c3e0ca71ad:3,6b021451047201f3:1,6b031407c6686a12:1,6b06a3fe75d4cdee:0,6b0911f02488970e:1,6b11145cdc8967e2:0,6b22c8452a62c002:1,6b23ed6a7511cf99:2,6b25b05b4beb9963:1,6b3147482d87f7fa:1,6b3e84e48f39ce37:1,6b41bfc01666b6a2:2,6b4f33f723531fc2:1,6b5972f79836bd05:0,6b5ac9588b7d6c36:0,6b62ca2817c34790:0,6b64165af00f8a30:1,6b68a99b87952117:2,6b6c5daa6182159b:2,6b6ce4507c46235e:1,6b6e9479979e2f51:1,6b6f5a04e98b50fa:0,6b7b0854fa654775:0,6b7cae8fe94d9272:0,6b7e1ce488d6598a:2,6b8278129b6a8128:2,6b83856013f0cde4:2,6b88f3e3b0cb2761:2,6b8dd56fb36e0ffe:3,6b94c96384760cf5:1,6b979939581f3416:3,6b9ee5baf6b72eb9:0,6ba974880f3c9dac:0,6ba9e0765dc067a5:2,6bb43ca439d44e56:0,6bb54defe87a9dea:1,6bb906f5e9e58018:1,6bbfb67c341be8ea:2,6bc3127fd32f47a4:3,6bc6c027be155ac6:3,6bca5815aac66502:1,6bd3ffa641a63f54:2,6bd60da0f0c216f9:1,6be3346d999dc37e:1,6bea7dd28e49f793:1,6beaf3f25a61bf91:3,6bfaf07665fefd7c:1,6c063f057df0df85:1,6c0ae246978a04ea:1,6c101242ad00f605:1,6c112ea0e38a4313:1,6c1327b31a3bf003:0,6c17b88e3fdd0604:2,6c1df72179a00db2:2,6c1ea6e4e8501a2e:3,6c293f3ca3df41b0:2,6c2d4f44664cf11a:2,6c34e8074d59adee:1,6c3528cae27c8340:2,6c3730afd35bcd57:1,6c3e3189aba50292:1,6c4ca2b14367d655:2,6c4e396d41c35544:0,6c509aad06b6cf64:0,6c563b4acd614691:1,6c5836281aae0b23:1,6c5939d66797bd83:2,6c5a42201deceead:0,6c5cc4663da1db58:3,6c6f79bfca9a7475:1,6c6ff9933caf18ee:1,6c75764d57e57a5c:3,6c76c13c1df3b6c3:2,6c78e51599e5c1c7:1,6c7cfef3ad22acbb:2,6c7d3d037b7bc737:0,6c7f8ca51626e36e:1,6c80a47e99e516d2:2,6c8a9842bee6a9e5:0,6c8eee6be6a2249a:0,6c90cb5b7f2949db:3,6c925c14aadab3af:3,6c95f34588583079:2,6c97497e376dad10:0,6c9e03ab9ebe5e23:3,6ca285421da15939:2,6ca29db13c1f334d:0,6ca380be03fc3a1f:0,6ca40bbb99ea4549:3,6ca9f8058268312a:0,6cab7d43cbf06bbf:2,6cbb8ea1c688205c:1,6cc82cc5992b9932:0,6ccf99e584576fd8:3,6cd044ed06e666f2:1,6ce8adccc28b7a83:0,6cf081a0738b160c:1,6cf9959966c0033d:2,6cfa0d9a7a7b1f2a:1,6cfb4fd2ebcb16d6:0,6cfd3483a5962a53:1,6cfdbaaa63377a25:1,6d055174b43f5670:3,6d0bc72f1985b7d2:2,6d0f4be943041e21:1,6d1479a443e3ca1f:1,6d1565a1ce00dccd:1,6d1eb2e0745ef9a2:2,6d1f152d24b851a0:2,6d22f05f673575b7:1,6d2af8d164383a75:0,6d30a3e4d3ede6aa:2,6d30f8c80cfddae3:2,6d35549622531fcc:0,6d41495bebc45123:0,6d43d172e159f344:1,6d4469ff4535d0cf:0,6d460cab476510d2:1,6d4bb17afeb1f93e:0,6d4de95fd3247301:1,6d50c2b6c5e78b26:2,6d524a4713788df0:0,6d53b728308a288f:0,6d5c2c8b997f3957:1,6d5f977dea469072:1,6d6a1eaf9c3b9f18:0,6d6ac1dc56787780:0,6d6c528152510a86:0,6d6f016878340b67:0,6d7f60f56a38b10d:1,6d807d2bedde868c:1,6d81f27433309d6b:0,6d8804eedf1d8bec:2,6d90e2b489156235:0,6d941940c855bd92:1,6d9545b7de6f671d:1,6d96ddf538baaf81:1,6d9cea98bb2355b1:3,6d9d6f4095d71080:2,6da0470a1bdb4bd1:0,6da1f8c9b3015342:1,6dabc5ab53717869:1,6db572c505e12f46:1,6db695710a06b3ac:1,6db82365098162f7:0,6dbd4888f3a65d56:1,6dbe4a7af7f65ac0:2,6dbf4f8449b472b1:3,6dbfdaa567758c66:0,6dc87b94dd41199d:1,6dcf73427bcd90aa:1,6dd20a1861184fb9:0,6dd89215d1521cf8:1,6ddf0015d37f119e:1,6de71c29fd412324:1,6df6f3a8d1b45d52:3,6e01f3da138e2449:1,6e06ed15b23c30fa:0,6e0e346c7a92d175:1,6e153fac3453d7c4:3,6e192e47d6bc8820:1,6e2b299bcd4c3491:3,6e2b5ed011a704f1:3,6e3ce9616cbcd8e3:0,6e416f5b3fa4dbe7:0,6e45e09c06758c61:1,6e46e9fb0b2f6529:0,6e4b62e0c11a2fd5:1,6e4bbbc1a2f63582:3,6e53217a181fe9f2:1,6e5c651be8d9c603:3,6e61fe7a658b09b2:1,6e6ef2763a3daef7:1,6e6f3b2d1546aa93:1,6e7ace171cae625b:0,6e8076e7b559b61d:0,6e88e907425d1f70:2,6e9268403e105f30:3,6e94b7fc67cb7d41:0,6e958b836c4b72eb:1,6e9b76bfc27624d5:3,6e9f2dd19f0da204:0,6ea523a3dccbf9a3:2,6eb3801b2485de7a:2,6eb39574c37bc98d:1,6eb5007d482b1abe:1,6eb66d5117f2feab:0,6eb6aeddd6d1a171:1,6eb88a0b5e2553ab:2,6ec3f694c9bad6b6:1,6ecab12e4f9f9828:1,6ecb2cc10881f434:1,6ed0ff0c82d87a48:0,6ed29a803d359506:1,6ed52a467a297c3a:1,6edb70e5a01540db:2,6edfd53be5ecd346:3,6ee8218f954a5ff8:3,6eec2c251574acc8:1,6eef506b0f77cbc2:3,6ef06cd0464f7cfc:2,6ef348969264be34:2,6ef36659b4e67a1b:1,6f00c954fe0fd8c1:1,6f19a6994312ca54:0,6f20fafeef9e1c7a:1,6f23c51a75703794:0,6f266b42cbb7a674:1,6f2ffdfaa6a39af0:0,6f465e4cb5cee288:1,6f46b8e38c5d076e:1,6f46ba79b77d670f:1,6f48f0c2db1e67a0:2,6f4a410a9e84b790:1,6f4e0edd14e64a48:1,6f50dedaf48851c4:2,6f5d8bd02a5d8bdf:3,6f5f499e356494df:2,6f6438b19d7602ec:1,6f66cead9d05efa2:0,6f67af12030ef1d6:1,6f69a87bc8855eee:1,6f7069c075b75ed4:3,6f79ba97b08fb08b:3,6f7bff8f5e6c2c6b:1,6f8416d28aa5d7d8:1,6f8c570c6e84e5de:2,6f96448bfe3af877:1,6fae702f00bb6b80:3,6fafa68d89aa1de9:2,6fb11c8323cbaa8d:3,6fb23f3305340c49:3,6fb5044f841ccbd2:1,6fbc09c9091b15fe:0,6fbd47b5c04701d0:1,6fc3b4fb11e82d18:2,6fce21bcf6404222:0,6fd2f6801c92e15c:2,6fd73b82a7e06d62:2,6fdb77398d1bce4c:0,6fddcc5ae1d70d98:1,6fe5190ec8d2eebc:3,6fec9098195c5e60:0,6fedcbcedd80b771:0,6ff119d485177f0a:0,6ff311deee18cdf4:1,6ff5b26ef915555c:2,7001e3d35bf9ca36:3,70024aa5c15cb707:0,700647f68f7bcd48:1,7006ef4df40b3ea3:0,700e7e32c3f8db40:2,7013c30ca995af6b:1,7013eb3a806f87be:3,7017cbb5f148c453:1,701ab20f2b988694:0,70235c8dfb337ddf:1,7023f7dd8359e7ba:1,702aa2e79d60f1f8:0,703a8ffa2cf0dc34:1,703ef5c8c1622621:1,704d600adee1e4a5:0,704fa332608da949:3,7050746f2a33a5c6:1,7054ebec29f05319:1,70592d558f9a1bd9:0,705ad63523b76691:1,70640f73ccab0d1e:2,706b28b04c490b53:1,706e6a645306cdf2:0,706f24dfbed7bd1e:2,707386b3c5d0772a:3,7076a9ea7c785f39:3,707806615c0e4f1e:1,7089fcd1710821fb:1,7092d4b5703a2f76:1,70a2b6d22e6b497c:1,70aa8e17679a8d68:3,70ac5df9228901b4:1,70ad5b3ceb3fcdba:3,70b7608b26a260a2:0,70c6526a84ad6dd6:0,70cbf346c14182a8:3,70cee84e271ccd44:0,70df6a04dff94d26:1,70e2c3ebfb18f38b:1,70eb97117261d42b:3,70ed7385730fa802:0,70f712f28de2d7ec:2,70fb2cb054e9ebcb:0,71140cc2789e631b:1,71183c6a46b2899d:1,711876e15fbc9eb9:1,711ead542b64109e:0,7129d06fe2d50387:1,7129da820c7e6eca:1,7130c13f48f94ce8:1,71361de329e6c8bc:0,713a0e94e0309bae:1,713e5fa297016c34:1,7140273762296bd8:1,7141e8c134aacb80:1,71430636ddadcd6a:1,715dca884d14b3c2:3,716ac8e48171e726:1,7190303a213704d4:1,7191c0c417493dce:0,71977e4ad0753c27:1,71993e30ddd2c497:3,719ff535c0bcc95d:0,71a58fcb15ccc6b3:1,71a697e7d6449501:3,71a705b5685b0c79:3,71acb1b35cfc2bbd:2,71b75fb829fe20fb:1,71b8161e15b2d5a1:2,71bb737f5ec74027:1,71dea202149933b5:3,71e28431b9794ae0:1,71e5f8fcd18c5403:0,71f15c43dc7edc02:2,71f247fc52af39e1:0,71ffe6fddb6c80bc:2,7205590cba9c9bc7:0,722582bfcde47fae:3,722762cd992c1549:3,7239602e8ede0001:3,723bc5cbc179619d:1,723db673e0c076eb:1,723f26bf54443ae8:1,72445e14838a2f11:3,724757096769cd4d:2,7251044ea3b9228e:0,725c36662f176cc1:1,725ef10428298ef8:0,7264c95e8f633191:2,7268e31d22fb082c:2,727acd41f8202a5d:2,728210376cecaba2:1,7289370403c0409b:0,72903d5267507a9a:1,729452fad3c07deb:3,729464578f9edb68:1,729769321c4e4ca8:1,729a20edad5c4803:0,729b27cc492439b8:1,729fb3e14c558707:3,72aa1b0a01d999b1:0,72bda54d4d213ca6:0,72bfd565cd2d8027:0,72caca7a10baddd7:2,72d0164ab9e8e123:3,72d4d0c0df9576a1:2,72dab0f10c0fea96:1,72e69e845832c849:1,72ed34f0acede104:1,72edd0ccb4686cc9:1,72ee71a231619242:1,72f2088f7e0867dc:1,72f7d96b80de3c14:2,72fdd6d418e3175b:1,73012702cd138bf9:3,73052937548c4a4e:1,73062359225d101d:0,7306c44d4397adf0:0,730bb98a17ac3624:2,73113a779823590b:1,73125df748bc4d06:0,731706083e801d90:1,731aa89bc320ad28:1,7326d74e7933bc83:0,732c604ca1644a11:0,732e69a84634092a:2,733538c8d8f14f35:2,733eeb9d8a006268:1,734b2a13ccf77d57:1,734e90d976eb1b70:3,73511f705df7b725:3,7357f47532a69fa7:0,7362d535b055e9e0:1,7366da99a2838996:1,736aa556fb8cd88a:1,736bb5464ef47c7f:3,7371020cc2e45fb0:2,737151917cad7787:0,737275391d85d149:2,73745a48da355c0d:0,737ef28fbed7fa28:0,73821cc7d931008c:1,738aeae0845e6ced:0,738c7363b99afc10:2,738f8ed14e9a5fa0:2,7390cf6e67bc5332:2,73a0116eac02807e:1,73a06e52bdcd465e:1,73b0837922b3460c:1,73b3baab0aca8f49:3,73ba0b39194fda60:1,73cd9341b84c8cee:2,73d4e76caf2b800a:0,73d64f474c3ae7cf:0,73d6d74ae2e79f87:1,73dd2aa9628980a7:3,73ddcf7feb96cc76:1,73dede38b4377711:2,73f394bb4556a580:0,73f91eecfe94c379:2,740610838d2412a2:1,7407245e57bafcd6:1,74090144ec979ee6:1,740dea32e182d701:0,741445ae088c6b81:1,74146a3191dfe713:1,7414ff0450d381fa:2,74154f181ff1a567:3,7418a9b85c544d7d:1,7420933feb77a8ee:0,742b8f13a6a7758c:0,74349794f8bbfc5a:2,7451f1f2c07557e6:3,74610b24598aaa3e:0,746c7ae2df991938:1,7472fc3e1029f267:1,747b5e38bbf2474a:2,747f9a3fac409ccd:3,748002f03827fc40:3,7486bca2f815c7aa:0,74949f59558f41ec:3,74a7033fcfd20ef2:3,74b760cdb8ab1432:2,74c2fdd6ce200fb4:1,74e05bc15e9c40ad:2,74e78079fa5ae5f3:3,74e92f60a616edd3:3,74eb964aa8892396:2,7507ff528b7cfda6:0,75110609cfaa6526:1,7516eba52e755a72:1,7519b92e65204894:2,751a146180cb1f81:0,751abd2669b91fe1:2,75213da5a215858f:3,752536a0e08a5d47:2,7528ead01e776503:3,752987e092f90b70:1,75335102aaaf08dc:1,753768de53a69ada:3,7539c71f94ddebb2:1,753ce4614e146412:0,75426b16d3a530a2:1,75426f0587940a9e:3,7544f17c4db5ffa7:1,75483fcab002942f:2,754c13e4c4ae408a:0,754c4c70aac85377:3,7551217fb70adb26:0,7555286a1fa402b3:0,7557178a6db5aab0:3,755ad9c9cdd35afe:1,755ccb11f8c2d573:1,755ce9161a7adda5:1,755d6d46cfabfaa1:1,7565519e0ad9a742:3,7567430171e4a069:3,756a72f8c9a53f1c:2,756c9f65ea63d0e8:1,7572266fc182b973:1,758983b0d3424006:0,758c8c1d34c966e0:3,759624714a9c2e9a:0,759675850c75f34d:0,759b8fcc2345262a:1,75af7974025ad539:0,75afbb408e3dc5e5:1,75baa197a615f9f3:1,75c077881e7a68ab:0,75c6631bb6de64e5:1,75c747e3cce1a8b8:0,75cdfd8dcd4a7730:1,75d61e768765f2d0:0,75dd6ae439c30b2f:1,75e0bd2f3549346b:0,75e29a24c65b72d8:0,75e6a73585cddf51:1,75eae78441e917c6:1,75ee3d166dc94518:1,75efe8b0aec9b402:1,75f2cba7543b62bd:3,75fbc9a438bce518:1,75fc09c18920de41:1,75fcd41da0118816:2,7601621808a284cc:0,7601abe0c02d9876:1,76079dd1705c568c:1,760e37ffe61f86e4:1,7613ac1472f126a6:2,7624157363aad0c8:2,762969ecb1efc3f3:1,762c5ad9d2acc627:1,762f2e29db8670d0:2,7633e1ffa90d0e06:3,7634ef569469fbd5:2,76390672bd1978be:1,7643fc72524000fb:3,764920f4fc269135:2,764f5e54a5fde2d1:0,764fd991d7ae4174:3,7655681261201254:2,7658b009a34e568d:2,765d7adf549aed43:0,76614453e84d8949:1,76675685315eb505:1,766be88f01ace4f5:3,766dfc85617f8b74:1,766e62efa5994f94:0,766e9aa020056e0a:1,76732c0890c505de:0,768b4090c952f232:1,768c17b2d03ef3d1:1,768c677b41d75e43:3,768cabcbccaccbe6:2,76938d04a07da34d:0,76974b875b38f521:0,76987ea76e95e0a0:1,769aa5b66bd2db1b:0,769cf34d616715c1:0,76a1ec6dd35bfd7d:2,76a4b65ebcf612ed:0,76a62d26fd350bdf:1,76a69717f2ca8560:2,76b081a7cbadf9bd:1,76b3298976b4bc19:1,76b6c7867ff9ea85:0,76c090abbefbb20f:3,76c616d9f339900f:2,76cf66513607d1a1:1,76d20e833fa62cc7:0,76e437a5fe030721:0,76e65f6332af0c52:2,76e769d8d8d66154:3,76eb37f91637e95a:1,76f0c94dcdc418e6:3,76fe7334efc1a936:0,7702c5b487e5fcf0:3,770ca030f9939f4b:0,7716f7fd7982920f:2,771a0c0d1d02471f:1,771d1673e9bf6087:1,771f087085fbcf92:1,7720a6a31f218fc2:2,77238b1bdab9f27e:1,77244fbeb1852908:2,77252be6af9c98c7:0,77260943158f833f:1,772688118767a25d:1,77286b187f23b7c8:1,7729ac0c35c824c1:2,772ae44c5d4cf6f0:0,7734726fcea851c5:0,7740420a8f9972f4:1,77414ac3382eeaf6:2,774215520f4a2cd0:0,774e14bc98590e2b:1,77522c2406bef492:0,7753852bc74328ed:1,77548d013e745496:3,7759e06658ebf24e:3,7760d7cd9ade74ff:3,7764a94254d1d124:1,776e77e9a7313e69:0,7770c6d61c434a98:2,777147b2c6ae0fbb:0,77722540b002a91b:3,7774c46f209233e5:3,7776350e8fa6eb55:2,77785bf82f918171:0,777c7e0ff772c594:2,77861d02ea335246:3,778b6a4c8c1d8a2a:1,7797804957fc2667:1,779ccc6bdd8fb926:2,779f04c67afb8bcb:1,77a7851c14d9e916:2,77ae3ca03d4004a5:3,77b02e875b96c6da:3,77b67aadedffac2c:0,77c51441a0c83788:2,77cb586e85b6f450:0,77d9fed1f76a0c2c:3,77e01ee853643def:0,77e331b829bdee95:1,77eaa634d501f6d5:1,7810de58baa83f18:0,78142f2acec296f9:0,781ddc5cac318154:1,78211a483deeb43d:1,7823e87c7274f4a5:0,782a329e82cfbb7d:2,782c061987b8933b:3,782f3d4b80a88a7e:0,7832a4223ebe8ab7:1,78338cc28817e16c:1,7836dda0b5328199:0,783887617cee53fb:1,783906e09ae70974:1,784a66c4f94091f8:1,784e1ea2e8546ea6:1,7850af2a85e37254:1,7850bd9a303dd285:1,78519f0c989471ab:0,7861f70dca32f3a4:3,786b6c582ff3b1b4:0,786b95b4caefbf04:0,787171f2e2b02597:3,789c3f501ac1eee1:0,789d93231cedb9b9:0,78a20f1f2a8f4ba2:2,78a2ca935ccb2950:1,78b0af1146adef80:0,78b20b5152d443a9:1,78b3cd85d3877bc4:1,78b8bd147c1f7462:1,78c6a246e129ca4a:1,78cf60787e141d27:1,78d5e8867f128411:1,78de8736478a6ba5:0,78dff266aeee473d:0,78e6bd7d0a21a030:0,78e8d1ff5ca09679:1,78f7ac46d0e09b06:1,78fca516dd4204a6:1,790147e3e3846d3d:2,7904282aef084cce:1,790ac6019fa80762:1,79101e142661c6aa:3,791e01410aa5b666:1,791f41e3508c17ee:0,79203c2dbfe0a4d3:1,79235bdad0d402fc:1,79276beecac0390d:3,7930ea4b1b10e394:2,79311072925b5d63:1,793ac1d8e78cac52:1,793b0a21ad8e2401:3,793e9e701bde3b84:2,794213dee5bef7e3:3,79447e105b35113f:0,7945bda8c8ce9114:2,7945f6a7a6fab06b:2,79493c27078a0499:3,795daff6477cb300:3,795dc6e65acf9569:0,796034c6a3549872:1,796abfeaea566af7:0,796d64a6d7cdfd14:2,796f78d8cf65df9c:3,7972fa7f7d93d68f:3,797b83e67a35df65:0,797d15a37a964c7a:1,79828b5af4c9b0c2:2,799215cf69c91c57:2,799f1d7697921101:1,79a26b4262510d2b:1,79a544d64b2023b5:1,79a683144d0fa668:2,79a87efaed0dea61:0,79afc2cb24f5a68c:0,79b61fe5339a4bbd:1,79c2c522b6689b60:3,79db74fc7b6c3f4c:2,79ddce178a17bde2:1,79e4553c56d9a18d:2,79f1841c51951ac5:0,79fdcb9f61d9ee40:0,7a027cd32769d636:1,7a0b18108a94df18:1,7a0c46e82f53d79e:0,7a29c41c226df462:2,7a35fc06546ab49f:1,7a39432be63442f9:2,7a4732a7089a716e:1,7a479aebc7cb6161:1,7a4c0c273722f9ff:1,7a5b3283eb3f1f7e:1,7a5b5ec46706b3a0:1,7a5f7af7d246deeb:2,7a666dd62dc8d18e:1,7a67f95d19e6cafa:1,7a6f5f7cb173f7f4:3,7a713095fa2cacf0:2,7a7172d4b6c607e7:2,7a79c631e5e8f507:0,7a7d4a76c1a458bf:0,7a80e40607b0e346:1,7a84d674262f65b2:1,7a8e45bf6c58ec43:1,7a98119578e8a8be:2,7a9af171c292833c:2,7a9bd084c4af939b:1,7aa343822ed71d82:1,7ab2696d43e38f42:1,7ab3b36fbf8541db:3,7ab779e3efc8f12e:0,7ab77ec16d1260f2:2,7ac16eb8c50b5504:0,7ac4f2fa3b18a814:2,7ac89ae0aa80782f:2,7ad24596f51de26b:1,7ad805d8bb0a5e2b:0,7adab43cd686fefb:2,7ae71208f6fb431a:0,7aea2f4fb7f209ba:0,7aea65c45027df9b:1,7aec954eebb147d1:1,7afcb93bf9b827ea:2,7b0c6c7d498566d0:1,7b1e58b613d59e23:0,7b1f8590c9eb8814:3,7b212cc26db85ef4:1,7b2bde90eeb10f24:3,7b3a47b72b8c22d0:0,7b3adc0b2a3fa341:3,7b3ba6329d9fd442:1,7b3f86c0f39f77b0:1,7b46e79b8d213d86:3,7b51ad0f3a2f6143:0,7b53fcf6de2124a7:1,7b5a3bbf65288dec:1,7b649764185e7f40:3,7b649f0aa5e219fa:2,7b667bbb9397af6d:1,7b77188df7385e28:0,7b82167470e362ce:3,7b845858665d643e:0,7b91361b9e5e2aca:1,7b9155e34799385d:3,7b9d663309d3264b:1,7b9eff5c3d4d42bb:1,7ba3957d7f535549:1,7bb01a77127f098b:2,7bb1238997868f92:1,7bb138bbbbdaf2d4:1,7bb1fcad3da1d705:1,7bba568211226a20:1,7bbb3e96f723325b:1,7bcfdbb300369344:1,7bd5995bee6c06cd:1,7be51d5197044440:0,7be7c9fe62188919:1,7bec8af070649c35:2,7beeb00918e5fc6d:1,7c05895a91559ea2:3,7c0d5f5a35162e86:1,7c110079d48061bd:1,7c12900b0fef5dfb:2,7c1844c10dfa3fc4:3,7c245fcc42d40b68:0,7c289d0c1db2d825:0,7c2eb80a0ad06623:3,7c34174e3f083370:2,7c3a4ea0dab82757:1,7c3a67e783cd04b9:3,7c3d82d12cc5ee6a:0,7c429467ce825acc:3,7c473a96dacde1f4:2,7c485001deb8d41b:0,7c4ea1b5ed1847e9:3,7c59685957c0842d:0,7c6514b8c8e174bd:1,7c68b32ac278bf8e:1,7c6bd21ae5b4b2c6:3,7c6dd552056bf5d0:2,7c73f9a53a067fc9:1,7c7c3cda21b9d806:3,7c8228790e591545:0,7c850599ec6beb54:2,7c887be75044df2e:1,7c89d8e76510373d:2,7c8a90768a20ce48:1,7c91284683d43ddd:0,7c91c91d0673c240:2,7c92d100b4d50587:1,7c95b081c16fbf31:1,7c97b118db783b26:0,7c97e944b6280cf9:0,7c99e3d4eba8cb0c:3,7c9f0772d6cfc541:0,7ca7a50e9ed17cd5:1,7ca85eb19f49cf42:0,7cb03152a96f3ce0:2,7cb9db67e23e6f7b:1,7cbad15c9c0c7d41:0,7cd86e5ffe801113:0,7ce03a51b106879e:0,7ce7a11857e76eb8:3,7cf6391088adf35b:0,7cf6dae64f8da936:2,7cf9d2acdf15da08:3,7cfdafbcf97085c4:1,7cff17ee512065ca:3,7d0682af350e352f:1,7d0b537c2d4387e9:3,7d0ec850f67272dc:1,7d12d0331e9c721d:1,7d1e5395aa0bd5cd:2,7d237381d8680962:1,7d335af803baac0e:0,7d363bc58955260c:0,7d3ffde08b1027ad:3,7d4547590653682d:0,7d48f8ed6ab26307:0,7d49fc8b7431994c:1,7d53d8a9c6cc6b4c:1,7d5c03e30394d353:1,7d5fc7f5ee5455dd:1,7d6177f916b60f05:3,7d696cb4aa97900b:0,7d6c8399c0b2e6f3:3,7d772c6e4aa3602a:2,7d84ad671e70054b:2,7d8b82d14a03e6ca:1,7d8cfe538dea0b25:0,7d8f6a5d853cb11c:2,7d9f2ba9f3b984bf:1,7da24624c7bc55ed:1,7da26b1c87a72c99:1,7da99ffad9e04bdc:1,7dabcdf4cc7ba857:1,7dbcae15cfcbca4c:1,7dc0a24040ea3027:2,7dc1f0dc21707b64:3,7dc8ef36ccdd9b6a:3,7dcee63290eb6ee5:1,7dd3271eab3fe870:3,7dd599918bf81652:2,7ddbb96b7816cce1:0,7ddc5be9e2273938:1,7ddc80730e60cc7a:3,7ddd3913613a0020:1,7de59ad8e22c138d:1,7de6424165638e23:0,7de8ca5d0f62099f:2,7deb08a47e3cd566:0,7def2e48e555c17a:1,7df082f66cb7506b:1,7df635e7474c7d01:1,7df8272b054de0f0:2,7df884125f101832:0,7df9b9ad5bd2e7f3:2,7dfeede55ec170c9:3,7e00abc6fbee796a:0,7e03104399419fc0:1,7e053fe5503e1638:0,7e0e522c01b05a1b:1,7e12a81c2c4347c8:0,7e282883ad10643f:1,7e30e170fe9e3b87:1,7e35e5d1c12d3260:1,7e3bae8e5b92a8a8:3,7e42769d0e67ee7f:3,7e45c28a265a9182:1,7e4963a7984e7a54:1,7e49fb05228c89f3:1,7e4ba0017e308730:0,7e4d57b5d75604e4:1,7e4e9d36c747927a:0,7e4f280594caab38:0,7e5500ce8c43e143:0,7e5d1515faa98283:1,7e5fc4f69f76f5a8:0,7e78088f29eb5bf5:1,7e8086b4fdc38c91:1,7e81df4d25431ceb:1,7e86b747df7b85c2:1,7e88bc9718b49e91:2,7e8a57067e0f5913:3,7e8d86e0df561d77:0,7e8daa5f38e9408b:2,7e94101f00084916:3,7e9c7ed5ee88fbdb:3,7eacdc4b681179be:3,7eadf9b27bcb19b1:0,7eb0c32312b48205:1,7eb16bec541ac648:0,7eb4933376a0d639:2,7eb773d6cfac32b7:2,7ebc315ede969f5d:0,7ebfe368a3340d2c:0,7ec5c2df3be629a4:2,7ecc30a72c02eb4d:1,7ed07812c143f54e:1,7ed1b662a9044295:2,7edc752c04ff34e3:1,7ee22769f7152701:0,7eeba9ccb9a8b963:3,7eebd048822d0dff:3,7eefbaef0fb77187:3,7ef6993f2141405f:2,7eff22da3996abdd:0,7effe710d37cbd23:0,7f04b7ef727ab7b3:0,7f098b43594a2fe7:3,7f111a4a616b3220:2,7f2e6c4ddcd53a57:0,7f327a5bb06e5596:1,7f3fd255b781244c:3,7f41f1818a8f37b3:0,7f42999f4de44452:0,7f42ed5068ff0fcf:1,7f4b58a6579058e7:1,7f4bad68d9a82dd0:2,7f5670453dc02430:1,7f5860ab47779acb:1,7f587990ee4792b9:1,7f5a122cb61b443a:1,7f5dff7eee3e3650:1,7f63a13036e8e131:3,7f64cbf15b399463:2,7f650d78f8b54464:1,7f6a14cfcae734f0:0,7f7c768420b8af57:0,7f9048bcf8c3d2da:1,7f9072295a7f87a9:0,7f921be3525bf733:1,7f934eb97dada474:1,7f93fe0e8f3231a8:3,7fa30548f2462e05:2,7fa69a1d5573e6d4:2,7fac8dae00e71526:1,7fae545dcd99c096:1,7fafb038603cadbf:2,7fb35465ef6823f5:0,7fb63403508d4253:0,7fb960c50f6724d7:0,7fbb7bc1c0df86dc:2,7fc2bd39a1f27200:1,7fc371c78d3d6494:0,7fc4cae960616f43:0,7fcd9b0f655756b7:3,7fcda1fd6eb96b48:2,7fdc0c79a9a766d9:1,7fe5de0a0b59b08f:3,7fe8f00783d73dda:3,7fec34f8f8a9d22f:2,7ff2ee7b32ed8b29:2,7ff670cfd98929a7:3,7ff91908900399bf:0,8000492b1a055316:1,8003602744a692c3:1,8014dfa23787be32:2,801d9c1e5900cf4b:2,802542101462984c:2,8028cb80ae16d958:0,803369ceceb33bbc:0,8035fe163e071276:2,803f9c538c07f77f:0,804632aa45d0cbda:1,8053f1a8a3be08a6:0,8060e045a25bb75f:1,806142c27166a32b:1,80681020909506c5:0,8069b646d282a613:1,8079a0955c110b12:2,807a2571a203f5a3:0,80930ac3e44d8e9b:2,8094f6bbfc6f4c79:1,8098e3898636bd29:2,809df9eece47167b:0,80a0ec3e8394f25c:1,80a57ef1ea05aadf:3,80a59c61be25f7ab:2,80a607c0656886fd:2,80aa25f03ca8b61c:0,80ad6cc24afb97a9:1,80b41fd3071437fd:2,80bb7ac51cc100b6:1,80bc216e6027a8ce:3,80bdd65a64218100:2,80c09ca3cdb168f1:3,80c27f1b7c5ba804:0,80d2f8a9d380de9f:2,80dd158e921ad2b8:2,80dd599503cbc5d8:1,80de490cb6798600:1,80dfa745b57c8094:0,80e4ec221510a31d:0,80e6a20baa83fc39:3,80e8ae9e66d936da:2,80eea127cb40685c:3,80f2b329a388ad49:3,8109f1d6a6dac445:0,810cc0ec65edc30c:1,811267e1cdd3eb6b:2,81143e50c53fcdb4:1,8116a980f132b2ea:0,811e42e653d0c617:0,8120a149e5b87e10:0,8122720209bcfb53:3,8123a7d85a74af56:2,812c9c251756a06c:2,812ec6b93d1c942d:1,81371c700b88c156:1,813f52b07943f98f:1,8140151f5c39f0c8:0,8144adc32f643782:3,8146f04c6ff7674e:0,814769cea42e90f8:2,814a57ea77c4431f:2,814e75a965c8a84f:1,8155d846e800a465:0,8155e891741e4b02:2,815a001b6009062c:1,815f9c6219e3f24d:2,81699262c9961076:2,816cfd7b9201cb31:0,816d585198db65d1:1,81708562adcfceb9:0,818be0929d53d822:0,8190078dbcefadc1:1,81970e6ba6302493:0,81974727bc55fe19:3,8197d50e90c87c74:1,81b351dd47a3a71c:2,81b59d00e82c0343:1,81bd1b06f5b738f6:0,81bd3a6e1e9497ef:1,81cd76aa5e2f7a91:1,81d4bd61ccbc8590:0,81d7a565caac3a03:1,81e2ba831c9b075a:1,81e3bb0301d8cdf9:0,81e61d26103e94d5:1,81e83ce1bba1693f:0,81ea280bea32e984:2,81f557c93e766f9f:3,81f743d2e782ae94:1,81fd6d62d5dc650e:2,8201d02659f00179:2,820232ab42757b61:0,8206ac76a53705cb:1,8208d2832f5bd810:1,8212032d4cc6b355:0,8212534c6dde9903:0,8212953cf4e321d5:1,82142aac9db4bb62:0,82157caa26e293be:3,821aede0aa653f85:2,8224fa8a3e97d23b:1,8227a6be84e0c07a:0,822e2f3536e33088:0,8233d475cf19b940:0,823dd51e2f0edbad:1,823e0fc19c2a83d9:1,8241766a5c3be9aa:1,824509eedab03e29:0,82502c0175b94506:1,8251e80d3ef92fcf:1,825301724e3b8e3c:0,825494b251e403a2:0,8255b43f18d4a695:1,8255be2907644009:0,8257d1c3c9a3edce:0,826425d276d751ab:1,82653be68cb9a834:2,827bad084c6b6e8e:1,82850dc7d82ab681:3,82854eac8a7978c8:0,828951ac1f5484f3:3,828aded7f80494d6:1,828ba30c89a7666e:1,828db4ef955d63da:0,828ebbfdd1c02328:1,8290f52b4d06f7ff:1,829b3700d9a43387:1,82a5018872cffe33:0,82a723a28eb94a90:2,82b3f588cd8da6d7:0,82b9e2ff262a2739:3,82c580eeec929a0c:1,82c80fec63a92341:1,82c9f8080e46cf4b:2,82cf1aa644f3c3f0:1,82e0c74238056267:2,82e6b70268e8c016:2,82e7fee1ccae9b1a:2,82e8b7f1adc5886e:0,82f464275b119390:0,82fe56c5b881398f:3,82fec9145c7fe876:0,8309a49f50c1bcbd:3,830f45942fd58e89:0,83107908ad0bbd1e:2,8312ed05fe154749:3,8315ba514dd39014:3,83173c7094e96b81:3,831867449cd60fa4:0,831e384404e8c156:0,832e57c0fbe84e72:1,83300d9e90311351:1,8335008b0b5418ea:1,833aae1831631df6:3,83404dd81a1c894e:3,83447d72cf0cd72b:0,83461355937c0371:0,8347c099f47e75aa:1,8351f0da2ca0b0bd:2,835771e707083692:3,83585665bfa02bed:1,835b464a1a6b8c74:1,835b6faa7680fa90:1,835cbda9a5fa64c5:1,835d2502448c8b11:0,835ed25505fc9947:1,8360487cd09e92be:1,8369953d38ef1630:2,836b0bb6f137b4e3:3,836ed2fa9e54729c:0,836ff421a068cd8d:0,8371147a8676491c:2,8375fdcbf93e39b7:1,837769df179ccef7:1,8380c5590e7d455e:1,83834310d11ed5bd:0,838e9508dc28fd63:1,8390b3952e828977:2,83a04b689e7356ab:0,83a33dc21b0691a2:1,83ac141af56da5c2:0,83ac941979d84d7a:0,83be84538be8c4e5:1,83c4515bac11ba41:0,83cc27c1b07a9635:1,83ccb1b56270f560:1,83cdecc1c9ac6202:2,83d2d024466a778f:2,83d2d8e3e76d90f9:3,83d3006c9e5b3235:1,83dd6bc0324419c6:3,83e0b12925c75492:2,83e3ac12d4229cca:0,83e41b47a7f67587:0,83efa6806417d32a:0,8400586ae8fcd2e8:0,8401bf66b12a6489:3,84098f72b4af5efe:0,840be75876d0ffa9:0,8417569e96ea8569:2,841cedc221de88a5:1,841f9ff213fe1d88:2,8426fcb605af8a48:3,842843229256d306:3,842fd268da7f9c2e:0,8431eef0334d1754:1,8434ccb42f2c5616:1,8440b1d936d1f604:3,844d1f4a9c45c4d4:1,8452f0826976fdd8:3,8457bc4b9da89537:1,845fc495f6cd0906:3,84604efe6286a89f:3,8462a7d7d3001f55:1,84677f666004b1ae:1,846f27019aaeacca:0,8479a22521a3da5c:1,847e7353e251ba1e:0,848d666153e4f168:1,84947fc11b062edb:0,84959d241e20b42a:0,849c77bacc6f92ba:3,84bf98ac993add08:0,84c583f263f42408:1,84c758d596155df8:1,84c7a5c191a44dbb:1,84c812e298251c2d:1,84cf24f31a40724d:1,84e2f3b7d0a3e237:3,84e68b024a15711d:1,84e930baf57a26c5:3,84ea724687107572:3,84ec7ff6d3b01911:1,84ee9c6dae5011b9:2,8505f334f84c9dfa:1,850d61b31d46f06a:1,850e78f822e0892d:2,851454c3e4f69e7e:1,85167253e9d6055d:3,8518f424f710e35b:0,8520c9661bb12138:1,8533722216a68894:1,853bd7013c81597c:3,854b04352504be9f:1,854d2e6faf2a7538:3,855536b136b6544c:1,8557c84d9a40fa3b:0,855ae5719e99e602:1,855e827e37dfdc5c:0,856003188177c061:3,85630571365d1917:2,85637f74be00ef95:0,8563831e87edd8f7:0,856c1cd928a7895a:0,85703e7027069526:2,8571b3602f71f8ad:0,8575f0ccf6998ae0:1,85832255061f063c:1,8586498e5aa367b7:0,85966fdbffd6612d:0,8596deab7c07f1f9:2,8599bd881c6a3cfb:1,85a3ab7302ca22b5:0,85a972817fd944be:3,85a998758aab68fa:1,85a9f18d5df0686b:2,85aa4431ba5fdbab:1,85b26f9c6a976779:2,85b36ab369c11c31:1,85b622bcae12021e:0,85bd37c1d549d1d4:0,85cd5272b29c84c3:0,85cd7c496bd39594:1,85d2f58c6ce6b772:1,85d4e1defbcbd927:1,85d9f2f81ed56b18:2,85dc6f0b529ddea0:2,85ddb968e71b8925:2,85e3ac40bf065bbe:0,85e576aa97186564:2,85e66fcb42447e26:1,85e748f498974dc4:1,85ec48fc0b8f420d:0,85efd7b44c994a87:0,85f065ed8d1b97ad:1,85fba7c6d859f734:0,85fdd0e4eb4fcc1b:2,85ff15d53b10949f:2,860214e60b3e7c96:2,860517d20bf9a4f4:1,8643a87bf31da823:1,86451202d88172fd:1,864b4fac0f575d62:3,864ce21013f98777:0,864e5f6449abe0fe:2,866266ac38783839:0,866bb0db35103c16:0,8676c8ec7a01edd4:1,867f708367b2daf9:0,8687adf05c87ce8b:0,868c0c67a532b3ed:1,869d9bbbcde17d47:1,86a31123bdff247a:3,86ab7460ed654668:1,86af293dab5f8ea3:1,86afbcd1dc236bfa:1,86b27de03dbde60b:1,86bab2628655c641:0,86bcb1c846417fec:3,86c48417ab6a70e3:1,86c5b8c38a678623:1,86c993d4c0896f81:1,86ce6eec3dcb86bd:2,86e39633eb853e56:3,86edbe647f7ff803:1,86efc938cc1f4ab7:3,86f0f7191f3bf4b7:3,86f8178500ca0768:0,86f9089a7e23d07e:1,86fc9bb3cc32f7a3:3,86fcebf04057a7e3:1,86fe46f44c8770c1:1,8703b9b09509f075:3,87058b82ab40beda:0,8706648d8db0284a:0,8707edfb89cdc698:2,870be1458412abb1:2,870e100919ce8906:2,870e791e6e3d36d2:0,870f37f372a09a50:0,8710f5e9ab06c525:1,87238eda532b6a54:1,87286e3fd3f48e90:0,872c283fd9d2e5ca:2,872e7c540ae9709a:3,873946d4ed3c8ba8:1,87445aa02878b4e2:1,8746f07ab0672218:3,874abe19b9fb8572:1,874c9607c9ab658f:0,874ccc309c624032:1,874f3dc040b1a61a:1,874f6b2d52ee6cff:1,875c12ea4658b656:2,8763ab120afd7245:3,876aa0b85581ec8b:0,87706f21dc67f131:1,87764cfd2606871d:2,8777f79028f0a31a:3,877a0593591c2abd:1,877c4238f8189459:3,8785b50f0cf22abd:3,878c0f5a186d8d5a:3,8790a8c908c38c4b:2,87a602fbf6b45b98:2,87aa65982b5ead05:0,87aaca8bdad25ef1:2,87b8ec48137252ef:0,87bb4c8c93231aa4:3,87c4eb463655040e:3,87c7f3506feef6db:1,87d4c473834fc18a:0,87d740b5ac39d0aa:2,87e1711f07d14263:3,87e9c1c8e6f0519a:1,87ec556fac16a7ab:0,87ee478a0c9ae233:1,87ef0728a0af6dc7:3,87f5191d3e3bf964:0,87fafd66086c2075:0,8807bf81cce9428f:1,880c817aa030fc6e:1,881a38acf4178a04:1,881bb434319850ce:3,8822a38e956a7f8b:0,8824bb88601e7210:0,8826d6d050ac5dda:3,8839ad79da3c948f:1,883d25f423d315a5:3,88410b07ef1202d8:0,88447a9cd3cc3fe9:1,8844b5effd3da196:1,8851abba89e658ac:1,8851f12abb2a75df:2,88597dd76aacb15c:3,885ba5c0b316a68d:2,885c1ae2d0f35173:0,88603040e8ecc92b:3,8860411937d3db06:1,8860814193ef52e0:0,8860c769978b7f91:3,88696c35c02137b6:1,886cb1c5e597bf06:0,8871dab8ebfa2d7c:1,8873cb0a5e339407:1,887d8f72ce649827:2,888db98c537482f9:0,8897c58b6bcab9cd:2,8898dbd413f75299:1,889d69e5640112ef:3,88a048f48bca62f3:3,88a9f50944f71c43:0,88aa4fd5fc0ae5dc:1,88ad1b0a4253f651:0,88ad714d2afb6604:0,88b08dab3475983f:0,88b77c5ed8d6024f:2,88b9c7bd7647f0e3:1,88c2f9728c5d5818:0,88c529ade36bb6e9:0,88cdfb6fa390ee18:0,88d02a1fec8a757f:1,88d31c4602c0e3a1:0,88d487a286c16571:2,88d5e454d39ba079:2,88d66156c5b97eae:0,88d6c68f17de120b:1,88dc5e55c35e9038:2,88edb2d311019a1e:0,88fa787cd02aaf32:3,88fb9cef4b539f76:1,88fc1ef9ccbda911:1,89013f9036618eda:2,890458213f058e5b:0,890836f0715f1484:0,890ff16e5e017710:2,8911ddc2b44af829:3,89185f6edba7a8ba:3,89211d3e59b92c03:2,89221f3b0b6f6209:1,892a97e303d29892:0,892bb3245b6e8b6d:3,89394fb6c77c3a32:1,8940f9f6bd8f5116:2,8953a16dfa28e0a6:0,8955adce31898641:1,8962316f45a902d0:2,8962381116d7a72a:3,89696143422c7667:2,896f5dcb519ee775:0,89761bc1fce9da92:1,8977db465638414e:1,897ad76f34d3d813:1,897ebd876af3dfdd:2,898532bf560264ee:1,8985781183707e4b:1,898eeb70469a77c3:3,898fd61e8f7eb105:3,8991d93bab15e1b6:2,89944684e659c7b7:3,899496559f0c2839:3,89986614372ac867:3,899dfbcfb25a87b9:1,89abd45a21e6c8d9:0,89aedfdd4e4f5482:1,89b6ff8364d5a3fa:0,89bf776e0ea58b03:0,89c6430d98231369:0,89c814645e827327:2,89c8c7b20438935c:1,89cc6e95e00dadc6:3,89cd00b2e1c7e843:2,89cd449d36ada8dc:0,89d044a20b593241:3,89dde83a2ebcdb61:3,89e140dddd517098:0,89e6d7b0188c83a6:1,89e7c91245e1566c:0,89ec0e739105236e:1,89ee0a65bf280c91:0,89f6f837a0b8e978:0,89fe84bebf8d7480:0,8a01865587633786:2,8a01c2fded7e64cb:1,8a04cd3539259ea2:0,8a04e34f5538ec96:2,8a054d1613be6a06:0,8a05bbf88688200e:3,8a08105872789569:2,8a0ae904bfca564e:2,8a0dff00ae943942:3,8a160e698f5f286e:0,8a3cf78b39c1b0cd:2,8a4673f6c2b3a6e7:1,8a4c493fedfb25d5:0,8a635edcbee22808:2,8a7461cfbbb2076a:1,8a7b7dc0b0f81f32:1,8a80f47ce3c07609:1,8a81340d569cd200:1,8a8fe98e75c34ba0:2,8ab2d0c5e6a27f82:1,8ab6f2030e5a45e2:0,8ac21823adfea8f4:0,8ac4c7bc92ee927c:3,8ac88a90f2f77ce5:1,8ad4a58e97b84f9e:0,8ae556569ff0936e:3,8ae67f569bf0c815:2,8aec6f4e857c8219:1,8aece69b6f4c18b4:3,8af1cd4cf2baad3e:0,8af4efa7d1f5f63f:2,8af7c590d82ceff0:1,8af9946268f72acc:1,8afbee34b96037d0:0,8b00118fafa9810a:0,8b00593affb2e172:3,8b0549d648a7e41e:0,8b05c69deb9d46e6:2,8b08840e106fbf4f:1,8b1d86db1d90ad0b:1,8b240acf06e4db84:3,8b3017338192d93d:1,8b41d434c66dcc5d:0,8b4a2ccf5d5db5f9:3,8b5ab1bda368e91e:2,8b60400717b3a680:1,8b64b3a35996df15:3,8b716aad0240bb1a:3,8b7db8577e82c4db:3,8b8693b111ad24eb:3,8b88a823f80a6fd3:1,8b93c19f4ca7aa53:3,8b94ba4058520f9b:2,8b94d30364198516:0,8b9cd26d41b57fb2:1,8ba159cca176898c:3,8bad04685319011e:0,8bb19f95fba93ed3:1,8bb7b1d2e3582425:1,8bbc2b619007f155:0,8bcb6391f7e8dfc0:3,8bd767a66c5eb22a:3,8be44c0792b71b96:3,8bec9b4f056aa20e:0,8bf444b50ebd0a57:1,8c03096c435600d6:0,8c04937aac086d77:0,8c08362ba8b9b518:1,8c0e245efe1bc033:2,8c1401752ffcb08f:0,8c156eb3cc5c8997:0,8c1ad30fc1a06e9c:2,8c1bf1e3fbcbeff3:0,8c1df7b55b72ac8a:0,8c25e214116aed4c:1,8c29176248b3504d:1,8c3886c4e4df6627:2,8c5302b12fefec64:0,8c56e49ec6293960:0,8c5da71ecfb6a3a4:3,8c6683fa62f05fe7:2,8c680c189c899817:2,8c6aead670695f16:3,8c6e5ce2bfa51140:3,8c76eee524795e52:1,8c8c84899b5ec495:1,8c8cd64a35ca337e:0,8c8d63fc6291b454:3,8c93755737e9ba70:0,8c9aa343917c2fb5:0,8c9b5d97165954ce:3,8c9f26bd1c8a8575:1,8caacff9a79e2282:0,8cab797be49dda86:2,8cae54efe8e25db8:0,8cb104da5844809e:2,8cb2fd08dd680f06:2,8cbbc1b23cd06679:0,8cbe6c3dbc6fb0cb:3,8cc071c19a762168:2,8cc1182b01a2f89b:0,8ce87197e27f680a:0,8ce997360207647a:3,8cefe93641f927fd:3,8cff1b2077b40f0a:1,8d07bc9657f83302:1,8d0b957a7d95036b:1,8d102dbc603c20b4:3,8d13206d3bc4918a:0,8d1957ccb2d4206a:1,8d1e8a1990dde9a3:3,8d213b07ef1e3546:2,8d2757147840af79:2,8d28e87b982b2620:2,8d2a23d2897dd47f:3,8d35aa9c64627b55:1,8d45a3bce9d5e6d6:1,8d4617de2c3cc080:0,8d4af219852503b9:2,8d4e9eddf22af980:0,8d51a8edb21fd997:3,8d5502dd884b6957:0,8d5f06f8544e251f:3,8d6006360027cfa3:2,8d7c34213717bad1:0,8d803b796129fd58:1,8d83268687cf5dde:2,8d8a4ad30842c2e4:0,8d947d7e5e0344b8:1,8d965a08c9f48946:1,8da1740079395f11:3,8da21949eadb5576:0,8da6a8a852687a50:3,8da6b299a57fd246:0,8dae0e409fb2dbcf:3,8db9d81dedf8336b:2,8dc49392b3fc2bc7:1,8dc533edbedf5c57:0,8dc80c1d37df0633:1,8dc8a40f72a37a19:0,8dce0d5cd3906ff3:0,8dce9f13269b3e5c:2,8dd25f89b9573f3f:1,8dd947e5784f9594:2,8df1af123a01072a:1,8df55a1c9163b963:0,8df6a328b4d6e731:2,8dfc42b0339aa73b:1,8dfee9edbc6417d7:2,8dff383a5a781520:1,8e09cc69639a1b00:1,8e180a33992f37c6:3,8e234fe4d1a3aad9:1,8e2fae1769e952e2:0,8e30d16f45ed149e:0,8e4138d46b4daceb:3,8e4643066aa19291:2,8e4b3005b42e4cbf:1,8e4d02018ce152cd:0,8e522cfab9232fc5:0,8e5957d66fc5758f:3,8e5a4509990d5965:0,8e5f5537dfbe435a:0,8e617064e53349f2:1,8e62f71800623108:0,8e66caeca2614395:3,8e729d99e9a2a722:0,8e74c3a4c1791e08:2,8e75ffba6588bf51:3,8e7816bf68f4f5a4:2,8e7be5d2657ad5f9:1,8e881aabfa02772d:2,8e8ba1aeed404209:0,8e8eac1b0c54982e:3,8e9671b91ffb988c:1,8e972c463562f305:1,8e9a14afedc13af8:3,8e9b71ca3cc77196:0,8ea60f2998d68919:1,8ea9fd71c6bf2378:1,8eaf5bf6f6350cb0:1,8eb766c6283f61cf:1,8eb8b0d1bcfba8ba:1,8ebff52c31d86a5a:1,8ec2a7505bffefad:1,8ec2bc5add9aeb40:3,8ed16a929e8e32de:0,8ed3ac2aca1ef968:1,8ed9cba7ffe2c147:1,8edd66a821b86d25:0,8ee50c499780f08b:1,8eeb5ce4a358e278:1,8eebf40123ef6554:1,8ef298584436ca58:1,8ef639e9ef7f7774:1,8efba813c8139d16:0,8efbb7f78ac38126:1,8f024144baa7be56:0,8f0440572adb7e47:3,8f06aae3b9274716:2,8f06fb235970c677:1,8f0c3303cbc7faca:0,8f0e9a9fd4773e95:2,8f0f88ec1062fb4e:0,8f34f6d426815ba0:3,8f36de52b05ca499:3,8f3b0b4918fc6770:0,8f4fa9b2e066732b:2,8f5a337f833b0c19:1,8f5a764a860ece48:3,8f5bb0124cdd8498:2,8f5fccdb5ea332b9:1,8f671d5176d5bd7e:2,8f6831469474327f:0,8f6abd00998643de:0,8f758ddb5c32223c:1,8f77d65d506051e6:3,8f7ca4a029a59706:0,8f85048a4f91f91d:1,8f90f7e5039037a1:2,8f9738045d2fe27f:0,8fa01c642dd5a0b9:1,8fa830f6dac23b85:1,8fb5e51055a5c3d0:3,8fb6d20e2263f7d7:3,8fca528cbf339148:1,8fcb2b2bfbfeed8f:0,8fcd9546395177fa:3,8fce60ab4c8620f7:2,8fd564133ae52525:2,8fd893951c026c42:0,8feb7c0e4f53ecff:1,8fefecc4573b1c85:2,8ff402fb04852293:0,8ffc9b7df478d09f:1,9002737278ee714e:1,9004fea39e9a8ed6:3,9006b4393499bca5:1,900b3ec95506f6a1:1,900e3311f69a81d5:1,90165e9bf0ed13dc:1,90202ea1112540bc:1,9021d52ce23bea2d:1,90243866ec1fe80d:1,902458bee2fa5812:0,90268223a132ef64:0,90278de97a867a7b:1,902c04537d78d736:1,902da6110f937fc3:1,9031f96f8a2eb859:2,9034e2dd4f9eb084:3,90373e41b399c3e4:1,9060f5a26f60683d:3,90615e78cb961f55:1,906e40ecc4fcb716:3,906fda33280c8a33:0,9072e329b20148c7:1,907500a1ae243953:1,908c4fa5672f0d1d:0,908fb95a635ea0dd:2,9092e8e1a1e17b26:1,9096c28d0a319fd2:1,9097d26da18f4ebb:2,909f7ed0e363a1e7:3,90a1aced76ac4c05:0,90a2b170e09ee643:2,90a3d1a97d5d4047:0,90a98cb61f25596d:2,90ab2ad926fa52ba:1,90abcd7df5567e3d:0,90acfeec60dab74a:1,90afe8e6615e7a36:1,90b3a8bead43dd5b:3,90ba751cdd9280ae:1,90bcdd6b8be8a6ad:1,90c0f7a98f7d33ef:0,90c45ec2a130db21:1,90c8a793da94d172:2,90d011410c4ac01c:0,90d1098e758dd2e0:1,90d252917c2f6268:1,90d25450fcc128a2:1,90d42ef0d6396160:2,90d9675909087d6b:3,90dd6d31ce67e112:2,90dded2e887299e3:1,90df9ddc20c1f1d9:1,90e1899f7df1ce2e:0,90fe3be9b9aa6b3f:1,9100b76e9a1cc605:1,91070043febb7393:3,910af490c3653261:1,910f9163113dbdcb:2,910fcbd572d2778e:1,91108312baf7dd71:2,9115cabf513948b1:1,911fbef7d5d2386e:2,9120e59663e0975d:0,913175638bcb9b45:1,913209202baca4c0:0,913333c8fd9bb85d:0,9135b98a94036447:1,913c2106e4d4b3ae:0,9141e1a33c4130b4:1,9148b1501a0f54c8:2,91619a08824404fc:0,9161c25563692a88:0,9162bf86a1502b70:1,91633f4149401741:3,916614a67a41d684:1,91680aa5fedf1661:1,916c320c180e6524:0,916cf58be7d1bf0b:2,916f355974918fbb:0,917751e81a2dc260:3,917ca5bfc009f132:1,91849ba93f5566aa:2,918f84b22219153b:1,9190747552b1dcf1:2,91abb50193947555:1,91b07af95f87c63b:2,91b81a853c843810:1,91b9f01a56d3d898:1,91bae6c78bd8dad4:1,91baf423d77309ea:3,91beb57256b72aa4:0,91c4b1f6c4866e8c:1,91c926707b6f0eef:0,91cc8c8c2b28d8be:0,91ce1344a6070efa:1,91d5ee95db49283d:0,91da4099644ae4c7:2,91da8e0db280ace8:1,91dc3e794d30cdf1:0,91df9c979d9035aa:3,91e3d922002a272e:2,91e7982e7b983a3c:3,91ecfb0f39d40466:1,91f2cc779812a7cf:0,91fd51281316e9c6:0,91fddfe30424a83a:0,9206e29b05bff6a6:3,921b295b4d94ea48:0,921d0db375627e1b:3,922a11a68159f3bc:1,922dbb9d19d48ea4:1,923266df295274db:3,9234d59deb66a865:1,9236e7b0440742aa:1,92413ca245362d1b:2,924898e7630f5f77:1,9248b0478f899ffd:1,9259d582087af278:1,9264ebb098ed522b:2,92685ba963cec552:1,926a5c282d63b581:1,92739f215a09c39d:3,9273aba050f5def4:2,92796295b47d80af:1,927a50c75ab1b0dd:0,927f1fecc7fdca49:0,9282301e28e51469:2,92845d0061f70714:1,92a0a24249b822ef:1,92ac73db6f6aa420:2,92b3f7fd7ae42b5c:3,92b5a7ea49930fe8:0,92c1a4da3ef42df0:3,92c203223c6bc986:0,92d0e40a5bba841f:1,92d4a14b5a6ecc80:2,92d4b255639e26dd:1,92d629680938631c:1,92d6bb70d225b9ee:1,92d7580c3e76ca72:0,92ea97962e2f315e:1,92fed7ee576ddec2:0,9303504a18c1d445:1,930530b697019b5d:3,930c8778d89b8676:0,931fdda102c6248d:1,9324622993b6d459:1,933242909c65dad5:1,933bf83fe1488864:1,9349c5f359dedbce:1,934da2242d96b6d5:3,9351b36787c74cdb:1,9352b4e7450d40e9:0,935812c1b08a479d:1,935a6493c298f794:1,935b3b723bf36db9:1,935dea6abbc75343:2,936c14d770b015eb:3,93715bd8f44b542d:1,937acc83508d732c:1,938028e01855da5d:2,93850c512c1059e9:2,938e406cbd57b616:2,9390131b30116e20:1,93988ba79b168f77:0,93a71c7065d23756:0,93ae3bd5685a2a1b:2,93b2cd1c0b708abf:0,93b320a942a3d5c3:1,93c391c0eb0787a6:0,93c6f2c35455647e:1,93cac67c9aeceed9:3,93cc50907f50ab43:2,93cf7b8582e40a0a:3,93d271e6af2f539d:1,93de7c6623ac5ac0:3,93e3f45b97310029:2,93f4f69b007f6510:1,93f714b4668b8a6b:3,93f885e4a6576b28:2,93fb3cbb39c6d9f9:2,93ff5f63fdbb188e:1,941119aed955b82c:3,942abf4ad0516698:0,94352432f8a693f8:1,9439617f17c80cc1:1,943b2eac130fd711:2,9440b6fb183cadcd:0,944470ded6322715:0,944708ef36a7d53b:2,944a2c1bb4c7e646:0,9450e428bb46f803:1,9454a97a72d04769:1,945778a92e7fa365:0,945b6d33253f8bf9:2,9480f4ddea8364ce:3,9488e09a6234f2ad:3,948c583989954c91:1,9492a42921e83cdb:0,949e74dfc73e8be4:1,94ab3093fcfb3d71:1,94abadef707ff72a:3,94ae93f69c1e49e1:0,94aef761b84715ec:0,94b0c72cb3062f46:2,94b6ddde6a46cfd6:2,94bf9f7fb213789f:3,94c03bc60575951d:1,94c560a4ea965b47:1,94c6cee3a9fd2392:3,94c83725d3ea5ded:1,94d142942919f505:2,94d18c0d42e8dd92:0,94d1a6035133f70d:2,94daf5bbaa311382:3,94dc87b45e2145c1:0,94eff1f3d8406d30:3,94fa7d338dea04b1:2,950132a2503c5cd1:1,9530d93b38ec9101:1,95329d2852b13c09:1,953468b5a0dc4ae9:1,953eba0130d28890:1,954ac6bf9bd729b9:2,954f860632ef3e88:1,9553b707ca782212:0,955ae7a5372499bf:0,955f1f1293e64334:2,955f269ec07db9fb:3,956a121d856273d5:3,95754e379c65ffb9:2,957565934357ef81:1,9583d9ba5993c0a0:2,95966513a24ab045:1,9599745b0c8778ae:1,959b03c77e719c74:0,959b826b419e12c6:2,95a42c5de96a0cac:1,95a84f02891b0702:0,95ab5bcf9a045554:2,95afc85a39a52096:2,95b50db4717f6e3d:1,95baac330f55e613:0,95bc5d8a692dc477:1,95c346dc59b77891:3,95c95909eb5c124b:0,95e49c65d39d1d0f:1,95e851f254fc31a2:0,95eb46d43ce705db:1,95eba431b08f2be7:1,95ed661c6b0a7e51:0,95f0122a9b804b14:3,95f016830043cf22:0,95f1c1f5cb1e0fd4:1,95fd647cc77b7a08:1,95ff1a355c187315:1,9600f6674d0a4e70:3,96013394a8d7297d:3,9605faa6c3ee7fd5:3,9606a4ecd7d40a7a:0,960911164edd5a7e:0,9619b2f9acbaa5bb:1,96216c578a07b679:1,962c4751263671d5:2,962dece4ade8da8a:1,962f13aa0139e80b:1,96323ec3940909f5:0,9636a2e54b2611a8:1,963f4883edd0247a:0,9641521e1cd3325a:3,96430c1b61c16426:2,964b4f994ee9050d:0,9655836223f681fe:0,9659347304acc85c:1,9668f17dfbcf1e9d:1,9672eb1db7b1966a:1,967943cb0f547c54:1,967a2949254531ff:2,9680cec5ec8d528c:1,9686f0f412468be5:1,968ff6ba53fe0996:3,9690819e524765e2:1,96923f4ce06ef651:1,96a088580b220b28:1,96a4380482adf065:3,96aba71f5b88f0af:0,96b04d7be0c3711a:0,96b21bc30f956f16:1,96b38b395225bc36:3,96c0d47577a236e9:1,96cc74944777340a:2,96d97087d4d3b23d:1,96da7c363a9352da:3,96e21ae186b5aef5:2,96f2a42aa1482b74:0,96f42971ea8563bb:1,96fa3270bfa11351:0,96fdd57aafb62cf6:0,97012d130ab2b717:1,970c98e29de73521:2,971056c5ce62e3e0:2,971a58308b9366f7:3,971a8864e01b7529:3,9724731616d26c1a:1,9729171a7400d3ee:3,97304efc4cb5797b:1,9732061559af993a:0,97329460228f9198:0,9749320ff0e96b96:1,97552c684457e8b3:3,976c0361eee60e86:1,976c34b922046b80:1,9775e2bbb6b4d28a:0,9775fdaf1e3aba51:1,97805e5dcc6466b6:0,978bd2a12a8a5699:3,9794bbcc7b66da47:0,97959fcf30febc03:0,979a6f3e1e33e75e:1,979bc4a85ff95edd:0,979d9d6bfa979b50:1,97ae8b23149e9f23:1,97b5115acf9d149c:2,97baedf534531f51:3,97bd2e709303203e:1,97bf712824454361:0,97ca456f5ce7d5bf:1,97cc82b2d7091a21:3,97ce1d856b7bc79d:0,97e2a081994a01a5:3,97e9f3cc568bee59:2,97f41d60c21904db:2,97f54c155c197990:2,97f8c133155b7308:0,97fb393dd625593a:0,97fbf209ed97bd5c:0,97fc366281d7e892:0,980549d48b7c4cd6:2,98063d9244dbed97:2,9809e93c5d2b3af1:0,980d895ad424494d:0,980ddc86175ad134:0,981803c5defdc6f5:2,982096bb7760be75:3,982729be66c2f070:0,9828206c92ac89ba:3,9834cdff438f645a:0,983aaa31e8f04899:2,9841b3fc7c95f573:1,9842fc02c9e309a4:0,9846769029aa95a3:0,98472e713434ce29:0,984ff09d848e7855:1,98534b3d944d9bd4:3,985b979d74a303e9:0,985f04dda0642a3d:0,98676c1795eef603:2,986ad87212055762:1,986c5ff514b4fbb7:1,9887a8c1ab854a55:3,9887f5626144eaaf:2,988adc44690d0aaf:1,989b77d248a701e2:0,98a89a71ccef786a:0,98b54fda582de70f:1,98bb6db02a6e5529:1,98beaf129f8ea266:2,98cb98b60069b3ff:3,98cd2a0da17892b7:1,98cd83e07a878b01:0,98de1a079cdcd5b4:1,98e24c6c362dc5f5:0,98e401325a1f554f:1,98e7169d51e0054d:1,98ed166c369aff70:2,98f9beb655b45670:1,98fbbadbfb19bc9d:1,9900d5709e869590:1,9907441aaf2c62e4:1,9914d3fc9f05111e:0,99166082d10d84c2:3,99170a556aad6a15:0,99190ff8a384b109:0,9922d187a1e1b305:2,993c145d6ef6136c:1,9943ca7a59ef6a4c:2,9949e2824da0395c:0,994c7d990bd76da1:3,994d8a95204e31bf:3,994f52dff4297c03:0,9964a46d794cc60b:1,9964ecb90e03cbcd:3,99659a330d8f96a5:1,996a0262003b5055:1,996a0b45430b9f03:1,997583ced5540d99:1,997dfaee99ee5549:3,997e5db273231425:1,998074dd7139c237:1,9981b26da527f5d8:3,998719d6e1d9eb9b:2,9994d276469f3642:2,99a2d977007b86af:3,99af00f079a6e0ff:3,99afd8b968ecffff:2,99b12fb58f408d97:1,99b46bf19a62dab9:0,99b96f0a92475595:1,99c5f79dfc0db746:0,99d055dabd5fc9ae:1,99d28c08008b7aef:0,99decc9cac9b0e45:3,99df1f7a8a5fd495:0,99f5243c66735d7e:1,99f604325ef84d52:0,99ff4f328593d2e2:1,9a0488246c945480:0,9a0af02917a25aff:3,9a137d723e85adb6:2,9a1e102808824539:1,9a24d519c902d066:0,9a2d5adab72366ab:1,9a345dd93bad5ca8:1,9a456ac935f79d60:1,9a487e68fb989900:3,9a52abf145e8ab71:1,9a5a555473583ac7:3,9a5b4b19b7f8c84c:0,9a5d71c8bac80e3b:2,9a670dc36d15a44f:1,9a68d09821074bee:0,9a6a38e2d1642e8e:1,9a6d30d9b26369cb:3,9a71045a2bcd50ca:1,9a76c5db04faeb21:2,9a799628605a5300:2,9a7ad0ef481430c3:0,9a7e40702f2ce7ce:1,9a826bd1003d14b0:1,9a8270896ba4f290:0,9a8486f50d287c1e:3,9a86cc69a8ddd4fd:1,9a87f4bafbd97280:1,9a8927e3bcccb0ec:0,9a8c03d84cb9af46:1,9a8d7405a2fa23f9:2,9a8dcf7aeb9aed0c:1,9a9396a34ece4a4e:1,9a955ceb8473b369:3,9a989f37fc21c874:3,9aa3db03603674fb:1,9aa708c56568c1c0:1,9aaa0d783577abf5:1,9aba4932e7e82ad5:1,9abaf59006d35393:1,9ac35a75dc85239e:2,9ac9e9330133cce6:3,9acba8fb13db190d:1,9acd50dc809b7f12:0,9ace1eb97afe42cf:0,9acf7c70029a85bd:2,9ad845d5161585d8:1,9adb56eccb83990e:2,9adca1e9c7a87547:2,9add0dc765df9e5f:1,9add1f4b167edd0c:3,9ae051b8b69d41e7:3,9ae2b9a471d075b0:3,9ae5c2ca9f3a89ef:1,9aea88e2f3fb0bc4:3,9af2c12e100e23d0:0,9b0263bc3f2c0171:1,9b06a8d74949693d:1,9b07887d9582c642:1,9b08bc6ba35eddb1:2,9b1783f517ab9471:2,9b1b76467d7491d0:0,9b2d514ac7600f6f:1,9b318c16e742c891:1,9b3c6eec55155e83:1,9b3ef2ec08b7f804:1,9b56d4012e92835a:2,9b5c049176d177a5:1,9b5df2d85b524445:0,9b6f3d36c736f89c:0,9b726b3d5ef9d507:2,9b7f3f6fa407464b:2,9b82c6ccdac96d10:1,9b8740349d61617c:3,9b97bdcc5424ab50:0,9b984b41e84f44b4:0,9b9d6822dff58751:1,9ba9597b9b9bec6b:1,9ba9aba46cdc64a9:1,9baa0abc28ff2734:2,9bac2fb9053bfd71:1,9bb50051eed020a0:0,9bb80dc058063aa9:2,9bd2ac811bb11569:0,9bd7c776c1e6a54d:2,9bd8a5b21441891d:2,9bde90ae2ceb5f5a:1,9be74699d198e27e:3,9bede63c87cd4a1b:0,9bef6d98cfa82286:1,9c0b83226317dea3:0,9c0bb95c9687cc86:0,9c12ea57b27a672a:1,9c160258af41d6cb:2,9c2574954ded10d1:1,9c2674bf0f4fcd39:1,9c27595483eb3e5e:3,9c27f02e2463c3ca:1,9c2c4a915bed98a0:3,9c2d613fd18572c3:1,9c396537d59a5be8:0,9c3a0554be0c6542:1,9c3e3a13423443c5:1,9c44ba53ca28b63a:3,9c4fa851b595e56a:0,9c56265916b08c79:1,9c5a464f0ad3982c:1,9c5e31405b21f23f:2,9c657dc1e853cd28:1,9c65959b8e03397c:2,9c66621d64dd7513:1,9c77b905221522fe:2,9c8073d316a4a327:2,9c91d1cbdfc74439:3,9c92bb7ccc0a8290:2,9ca28983e6eb2320:0,9ca992c76a8dd71e:2,9caa44301ac90fb3:1,9cac473c85d403c7:0,9cb21378d3e6d079:0,9cb4dedaad2670a5:0,9cb5df78ec63dab0:3,9cc7f7730789a25e:2,9cce6c4f1a34d7b7:0,9ccf82c8b05fbd3c:3,9cda833a951882ad:1,9cddfbba889bedd1:1,9ce0536e2aeabbd1:0,9ce6ca73079f5ecf:0,9cebe57a18055a1d:1,9cf08753c14858f9:1,9cf4191659f2f6cb:1,9cf7b677e8077d05:1,9d00f6997091eb35:1,9d0237e8ef94a17c:3,9d05a7fbdf1b1810:1,9d0b380abacdb7e4:0,9d0c33c0b326013e:3,9d0def3174fc765f:3,9d0f8dedbd2c5536:1,9d10946232664a96:1,9d1183b83f24010e:1,9d169330c56caf2f:0,9d1f2402b114f59d:2,9d29234598781f63:0,9d29c34817d03c0a:1,9d348ae77891431c:3,9d3ad9c0395f10df:1,9d3b6e0feffadb8d:3,9d426760a6d0b65d:0,9d50e366f6f72c5c:0,9d5693e91bd18de4:1,9d615beabaa592d6:0,9d656a53b8096f55:1,9d728a2e3b363728:2,9d779791bae02c28:1,9d7d30748fef4991:2,9d945c472fb5d0b1:0,9d9eb5bca699ef4a:2,9da72a4181bb021b:2,9da7de17f95cd972:1,9db0202b7e1cefb8:0,9db48fca3da05349:0,9dbc423cac87ce79:3,9dbfed5c0d4bc225:1,9dc6831d5bb75f81:0,9dcb487c0fa887f0:2,9dd7612a949bb6ac:0,9dd86cdfecd38521:2,9ddb2a15d55c1b9f:1,9ddcb1345941a141:1,9ddd377b2c1c476d:1,9ddf17e2ff302990:0,9de74ca1b71f3031:0,9def582df2468505:1,9df20bcde7f3ffc6:1,9df3dbab64eb319e:1,9dfaa2fae0a569fb:2,9dfb18f1f9f965d2:0,9dff92c1ec3d90a9:1,9e06c04cfe421664:0,9e0dc5ee4e6f5cea:3,9e0dca2fff7316b7:1,9e193c2f99931132:2,9e1c59fbcd6c16cf:3,9e1ed25058497c7b:0,9e30f8d05214e875:2,9e366e332f4bcb12:1,9e3ccc43f6f01e35:1,9e3e6c215392d83b:1,9e418021fb8f6a88:2,9e4708a181abd4f6:2,9e49ad3ccab3021f:1,9e4f81b99ded07aa:1,9e4faafbdb0e7ecd:1,9e5dcabfc2e6a9b2:2,9e6ac393f0ac74f7:1,9e7867ebe0c3d4df:0,9e87cba2790b6e1f:1,9e87d9e5e4cfc791:2,9e885e46161d5147:2,9e91825b1ee3bfad:0,9e9aa7839ddba68d:1,9ea61f3ef16173ee:3,9ea6afb20fb5161c:2,9ea7089770811bc6:1,9eab5a286983face:1,9eae332c17286029:0,9eb32a16d58e43cb:2,9ebad7ba07dd4e1e:0,9ec3b1396bec4c05:1,9ecabda32a1cc348:0,9ecc0c2dd58c2fa9:3,9ed1abe1cd9a3b03:2,9ed662e55402f1e0:1,9edcba70641cba1d:0,9ee65f13f8431526:2,9ef310392f052348:3,9efb8f9d66518188:2,9efc772c21e5db63:1,9f0796f0ae7dd44b:0,9f0cb42930e53560:1,9f0dcfd98a683499:1,9f103755919c20f2:1,9f189dc70561093f:2,9f1cddc6ffaff676:1,9f1f62a9503f5522:2,9f2145d4dd09315f:1,9f2655430ebf0a27:3,9f27c09c84fd2ac0:1,9f2c6512932d581b:1,9f2e4c4da2b736ba:0,9f4793b5b328c871:2,9f4d1f7cd0714ef8:1,9f528bff7adeb68a:0,9f5770f52e11163c:1,9f5bff2261bbca07:3,9f5d319a0f62fdec:2,9f66ef2d2a495ced:0,9f6f7ed65b4cac99:0,9f708ac6d5bc6184:0,9f716eda62cfb6a6:1,9f730dfb96c1db03:0,9f7439e054085184:0,9f8289debdb51de4:0,9f866c2a85248048:1,9f8f3726bf3accd7:2,9f9331c06864a419:3,9f9a1551a67aa7d4:1,9f9dc5ba9b71c0a5:1,9fa586c8639ca37a:1,9faa40b6a340e8fb:3,9fb23462f6797536:0,9fc665ec84589f21:0,9fcd7426c0376230:1,9fcdd7e9f7fad836:0,9fcf8690c49ab143:0,9fd10e79ec10523d:2,9fd990be05897423:0,9fdef92b4faca574:1,9ff05588ac89acc0:3,9ff0a7ea38b6bee4:2,9ff0e520301613f5:2,9ff2155884e55283:0,9ff59f4868867693:0,9ffbc9b0091e683a:2,9ffe60addf1bd67d:0,a0140e50d8ddc2bc:0,a01437d06610c470:2,a01a5b6b13f42e6b:0,a01caf7fd4b5557f:1,a0226f11f9de2caf:1,a02b47e29c3554e0:1,a02d61aa11b101c9:0,a030449a16e15cc2:0,a031ddf31e8f35bc:0,a03262fad7ac49a0:2,a0398a4868f9e84a:2,a03b24f1955be7f5:0,a0539fb335ed4a10:1,a0569334ada43966:0,a06013e10ce5c345:2,a0638341e0d42c4a:1,a06e97daa45a3723:0,a072ec69edda6ad1:0,a0752799026bb91a:3,a07e69b87b920790:2,a08214f02ac7d278:0,a091ed2b3b14cdc1:1,a09570a476b9a545:0,a098121d07ada8e0:0,a09d82a4221cbc42:1,a0a2de6444d40145:1,a0adb5638376aef2:0,a0b0e5e9f2eaa970:0,a0b2074b504fc2cb:3,a0b623a8bcaa36b9:2,a0c09a7f466586f0:3,a0c5065a240e345c:1,a0cd3f0fb8f6b8c3:1,a0d01ffdbc7e190e:2,a0d3f5c306c38825:1,a0d9ec71905dd894:0,a0de9958d8552a7d:2,a0df996222a1a922:1,a0e30e94948d1cbe:1,a0e75c64aebd2ee4:0,a0ed824dd91ff7a6:2,a0f126c3b85a5f91:2,a0f5356a29925591:1,a0fac228f602abdc:2,a0faf7c298f403f7:1,a10df856aec529d7:1,a11f31fbe47a1626:1,a124632955e52ca4:0,a13148e5df120f64:1,a1324a983df40213:1,a13beb2071823429:0,a157dfb9ee519f7b:1,a15d0e5c90b5d26b:2,a162571a0b9a36b2:1,a162c7ecba1c5330:1,a16b2a339fe841dd:2,a17545e823b6c62e:1,a180988911e6ceae:3,a181b1f914f05476:3,a185fc6357679b90:0,a19626e0f7b4ced6:1,a19d4c752dad2bba:2,a19f5c7480991076:0,a1a74ceb5db690ea:2,a1b1be77ea3db16e:1,a1b4991cda181fe3:1,a1b8504d7404e5d5:2,a1b9d14ef3624d5a:1,a1bcdfe0a7cce965:3,a1c09052b9dbe05b:1,a1dafc20116aec2c:1,a1db80f67a94bf12:1,a1df0bb317aa05f6:1,a1e41099a2366a4b:0,a1e77576552b7a99:0,a1eac691fd0e8402:1,a1eb054e99414114:3,a1ee067b5f1b20b5:0,a1eff197fc25cf98:1,a1f6ec89304b697f:0,a1fccd60405aa1b5:1,a202475dcd70dc8e:3,a2045139f6115bcc:0,a2047fb269d4aba3:2,a219f6f0a4b4b998:0,a220ad1743941937:2,a2270289bbfcf6c5:1,a230c6b537a49f15:0,a23551ced1adddaf:0,a23ab749c0d9ebd0:0,a23e63b31d94f33c:0,a245dcc78280cd25:1,a24ab097d8ec5e66:3,a25384f4486cb646:2,a259e66472b4c72c:0,a25edee9eec99184:0,a260b223857399fc:1,a265749bf816bf18:3,a2665665257d87da:1,a269bb9af8d875ed:2,a26dd02da5d799d9:0,a26fcc3baa5213e7:1,a2720a25a22f9294:0,a2757a7af0e49415:2,a27797cdbfc5e593:1,a27dce1bf44d66de:2,a29bfa21ac7c0a3a:2,a29cf81482eae3c1:2,a2ac075416239479:2,a2ac233aa370e67b:2,a2baa6360933306f:0,a2d7faa5ae65bd16:1,a2db43880693e3a9:3,a2e2c3c76fefd6ab:2,a2e56223ff9742fe:0,a2ec36ff1014e784:1,a2ec9d36863b3eca:1,a2ecd57adfbcd901:1,a2f368e973f8624f:1,a2f3693150177f45:3,a301ce03bc5944cb:2,a31151018f2e87f5:2,a31154a36572971c:1,a315312836413a4c:1,a317520f503762d7:1,a31e88b12bf74024:3,a320fad81e6d1214:3,a321eebab048f307:2,a32203feff34af1a:1,a32de1e3f08cb5ed:0,a331849d055e491a:3,a338a45d3ec7a2d7:1,a33f7d62bf6484ef:3,a3525df96952fde2:2,a352e02393d26c34:1,a353d95016cda323:3,a356aa75bbeefa30:1,a35e2a32927cb592:1,a35f4fece971ef56:1,a365f422c2e5a447:3,a376924ee9d883db:0,a37f253b60bf242c:3,a384c06e1ebc9883:1,a38528081a79b721:1,a388210f5e180a84:2,a38a608857df115c:1,a38b7e3f049d081f:0,a3986208d9ff4a98:2,a39e9022988b6286:3,a3a26f50f19f520e:3,a3a6b5586041ad74:1,a3aaeace6cfb1ada:3,a3b275dd23111e0d:3,a3c2a6536c847a80:1,a3c73b43d404f3fe:0,a3c85c93f52087a7:2,a3cc743f5dcb33b0:1,a3d4cfa7e1e6f2d4:1,a3e4e199ff0fec9f:2,a3e50f2e2d5d35eb:0,a3e8b85930b399ca:3,a3f0e5f2363b3572:1,a3f14b45e9e35d0b:1,a3f21cf12a42639b:1,a3f4531a52bc471a:3,a3f6fd1dee3094c5:3,a3f76f0b3edb847f:0,a3fe7d787b405e9e:2,a402c8428f68c73a:2,a409ab97d103496a:2,a40cd59a2bb581db:3,a4121b61a16c53d8:2,a4133996b795b513:1,a418e4cfd713421c:2,a41900f2727a665a:1,a420ce2c1cfc59f7:3,a4287cb341ca4380:2,a428fce64ee8a165:1,a42e391e46d6fb53:1,a4349f3f0fc28575:1,a43903b25cc8858c:0,a4483b8d3c2c3275:0,a44b4e0942f86dd5:0,a44b5f2d9969277c:0,a44db91ffb176c1c:1,a44eb089640851ca:3,a456f1e4bfef7498:0,a45b443592cb076c:3,a46461947c626974:2,a471a1bc8e796625:0,a478cf1bc06d0244:3,a47a9b7fc81b5f38:1,a47b7b34662da44d:3,a4873049e472185c:2,a48999c50bc1a7dc:1,a48ae71884f8faf2:1,a49aedc0474f39c0:0,a4b227281c5b4345:0,a4b70d6982f05765:1,a4bd00633b00fa14:2,a4c05ba22480f445:1,a4c08e4b6625bd9c:3,a4c110c4b94aaa6c:2,a4c1f54144461540:1,a4c226c895523763:1,a4cbaf9ed2fe2614:0,a4d31d73e6fa8628:2,a4d79df3bd0eebeb:2,a4dc34c2446f2267:3,a4e242c078ddfd16:1,a4e32131d7a60508:1,a4eb41bcba760bad:2,a4f00628cf1035df:0,a5087aa88c1cdde7:0,a51074c15686751a:0,a515276428a4a117:0,a51697e37973aa97:0,a51dd83413aff004:2,a521dd43f3d32cf0:2,a5393166f7826afe:3,a53e9a6508399dd7:2,a54113f0bbc5b6c2:3,a541c03717cd04c8:3,a54a6084698fd096:3,a54f032ea0f0f41a:0,a559ff4f10d4591a:0,a55c9ef65ae32003:1,a5612584cd41ce21:0,a56250ca1f756b05:1,a56984d2bbf3eeab:0,a570d54d692341e7:0,a57defea43b5c84f:0,a58214315ed54349:1,a583cf3ba0114829:1,a58908b3debf391c:0,a58c0fcff50adbcc:3,a59042332f8b0d38:1,a592c1c64cf0188a:1,a59c65d8667a2342:1,a5a98a94b1f1262b:2,a5aa3fea6e0b3896:0,a5af5fff7a1175ec:1,a5b4e286fa5c0212:2,a5b58c0a70be7dbd:0,a5b69c803880bf94:0,a5b6d043414619c0:1,a5c0a59670456f77:0,a5c0e73f50cd97ee:1,a5c7c329a723f8b3:2,a5c99356d9b468fc:1,a5c9964548b879d6:1,a5d369946d0915a9:0,a5d5bc7481475c5d:1,a5d7c99937c32205:1,a5de7f81fffbe870:2,a5e0511fee6df667:0,a5e0552c708be1ef:1,a5e22e0fab35d8ad:2,a5e69fd47c70613c:1,a5e6e715ebb7b205:1,a5ed554de72b2da4:1,a5f026c9ed36cd1e:2,a5f1d642a246c762:0,a5f59e9c08b0c0e0:0,a5fb8e04a94edd54:0,a6085c9c223ab423:0,a617ea7c41872009:1,a6188ea6bd3912a1:1,a619ec929cf508e4:1,a61dc2e36cbdfb0a:0,a6209df9b6baef46:0,a62602143808aeb1:2,a627b001b178b1ee:1,a628007b3d8c91ad:0,a62d15725776731a:1,a62da5b7c0c151eb:1,a63772d91684b54e:0,a6383101a1ffd51a:1,a63e3e320e6da001:1,a6478b561fe293f2:0,a64fcc250b7c3bca:2,a65b77130e1e69b8:0,a65b91246545627e:0,a65e1247012739c7:3,a6661d5da18abecf:0,a669fc917ff4706c:1,a66faaf484fb56c5:2,a671ea2fa21457e6:0,a6873ee9ae93072d:2,a688f85a2379fea9:1,a68d6365c93727bc:2,a69b009ffe54d960:2,a69eecf2386de577:1,a6a63b8184d24f8c:1,a6a768011459f2e9:0,a6aa566f131e9e5c:2,a6ad3a9e9fd58a54:0,a6b1f3fb41679d60:2,a6b95dba17da4436:0,a6d26f5ad99ba8c4:0,a6d3903030efa4b7:1,a6d72c09f6e8f4a6:1,a6d9db8e6ea29cfd:0,a6da2b1846a44690:1,a6ec7c6abadb6299:2,a6ed862188422cee:0,a70022193a8c8656:1,a700d768ab489c5f:0,a702947c286235a4:1,a70a7c9a683dd67f:3,a70b2e11eef40277:1,a7252707823ea4b2:1,a728263c0fce2e55:1,a72f980883901ab6:2,a73720701a6ceb65:0,a7377356db831c1d:1,a739ac7eb28d5225:2,a73c3e7bce8bd3f2:2,a73fb1520aff5d57:0,a74a1e8ab2319bc9:1,a74f5da77c446932:1,a7730669590e1291:0,a773e60a7c430035:1,a78af017c60d3886:3,a78d66f384e5203d:0,a79444859547845c:1,a79aef7dd35ab719:2,a79dfbc4aa3668d1:1,a7a6b8aead7ba11f:0,a7a6f11d659da073:1,a7aaa532b8c26566:0,a7b92142e8f84034:1,a7b954ad6c28cc11:2,a7c0a10661b7ce77:1,a7c21670bf340bab:1,a7c81fe5369d3949:1,a7c95765f245dc8f:0,a7cbbef3c29e8ad5:0,a7ea6f1a28c54594:3,a7ea8ec7851fab8d:1,a7effebea7f04184:0,a7f7524641d09288:3,a7f8409dc86ed831:1,a7fe896760617c3e:1,a7fe91e5f4afb9ee:0,a7fff61f6fc3719d:2,a8181df6e3be25b2:2,a81e4063d05db0f3:0,a821203d25d8fab3:2,a825852ff4f03f46:1,a82a714e24991321:0,a82cc6b18da8dc77:2,a831461083e03804:3,a832bc289e6a8b17:0,a83f63226396bda6:2,a84cbf6260ff7e39:1,a87617d2da53daa7:3,a8763bbe10914b8f:2,a87d22e42827f8c3:0,a88820fff9cfdfa2:0,a88b986c61664c6b:0,a88c845bdc5a7918:2,a88cb71553efff2e:0,a8968d836a0159bd:2,a896fed8b23cc170:1,a8a42289808886f6:2,a8a48f70a2b6900c:1,a8a4f4fc17b59d1a:1,a8a5789ecd0502b9:1,a8ad6d07884572aa:1,a8afb24e19e7e234:0,a8b4f89121ba292b:1,a8c0c7c28717fa91:3,a8c738dfa35d6deb:0,a8d184be2ab48e28:2,a8d3f36eadc2ec14:1,a8de66f810db13fd:1,a8de72f4132b61ee:2,a8e3f5b41236028a:3,a8e5e9168e51feb5:1,a8f3341ec8fb6149:1,a8f749586efc214b:0,a8fb70b6d1dd2da8:1,a8fc30bfcb22c1c5:1,a906ee3a8ac1e9fa:0,a909081aec79966b:3,a909cd0451445f8f:2,a91260671ad8b74f:0,a92031a0d3b2a799:2,a922e9335c221c59:1,a92cc4b0b1fdec13:2,a93e6ae631b97991:2,a942c650cb9f6e4d:0,a9459985782b0284:0,a951a33ffe3d43af:3,a95d4147b71983f8:3,a95e23a45b9bea42:2,a96167e69bfd0663:1,a9663358ebc0b663:1,a96bd815d8ed0b62:3,a96cbe520bd129a0:0,a974836577bfbe7d:3,a97d5dc889d2b07f:3,a97e863b551d9f94:1,a9810e2607df6d88:1,a98327271ec50898:1,a98912d9134c0d6a:0,a994856b76573a5e:3,a9956e3fc9d2f2bc:0,a995954e2adffe69:0,a995de37b39345c0:2,a997c858827052c8:0,a9a288c10cffa06c:1,a9a766770b099301:0,a9ac593d244a5b90:0,a9b0a6641a114166:3,a9b154e1a443f631:0,a9b56f6bf98a60a3:1,a9b71dfdd2f45552:3,a9be314833ca64dc:1,a9befcfb6cf5e21e:0,a9bf248431e1b6ad:1,a9c04d9d00360249:0,a9c4c0b28ee73823:2,a9c5ca609e33ad9c:0,a9c6ac002116e579:1,a9cac073df1d9695:1,a9cb58e7662dea5c:3,a9cd1ba0b703475b:0,a9cf1287956a8593:1,a9d30af71e5c7e51:0,a9d9198dab247041:0,a9db87e15e749aaf:1,a9e25b29b89f7715:1,a9e5b03b08e56cbe:1,a9e8e15ec8e7f861:2,a9fef6f4635ae216:0,aa0ac4a1bc2ba486:0,aa0b31354a44bdce:3,aa0e1df6104b863f:2,aa122af20f2e1b2e:1,aa134302b4d5d7aa:3,aa1831cae8f1b715:0,aa19c498705d0769:1,aa1a9c3ccf64bc33:2,aa25542c8e13aff3:3,aa31227ecefb822a:1,aa44eb7cdd21d8a1:0,aa489a77d8d56f7a:2,aa4c40f23bee4c09:1,aa550473bf24b334:0,aa5688fd95614258:0,aa58cac90048ded7:0,aa59dcf76b2ef6e6:2,aa5afc1e33ff2214:0,aa5fe158efe3e33a:3,aa6590d0769a5957:1,aa6811152f49dca0:1,aa6a8c5d4345953b:3,aa897ac0ca088a35:1,aa9289908b1f4f6a:0,aa9788d828ad38bd:1,aa9da242e2a821a0:0,aaa3648c62e81336:0,aaaa4f1092098fe7:3,aaabc79de1a976b9:1,aaac28d426e7aeca:1,aab2e17640010034:1,aabdc1b00763658c:3,aac7eedd53050fa0:0,aac9f7565e3d940f:1,aace8fb00c16aa9a:1,aad24eab802914f1:1,aad400df77c746d0:0,aad9f710dc49d12e:1,aae3ceba2ec912ac:3,aaf0d21a761c3bb9:1,aafdfd2bbc8a3f9d:1,aafe2d491e5b7e71:1,ab05b2dda29ccc75:3,ab0affc64f705ed1:0,ab1c9c4b92d33f93:2,ab24f7300698d9dd:2,ab2b2cafe4812ca9:2,ab336ec7ad2b92e6:1,ab3d06cf39cd9335:2,ab56b9f007f82677:1,ab6641f8abd72dba:2,ab677f6a57ce102e:2,ab6982d7ecb1bb61:1,ab69e3c7f33ea600:1,ab6b7340ad27dd6b:1,ab75afe8a1f01270:3,ab75dc1642241d9f:1,ab821db1179c67a0:2,ab8b6c1063f9a744:3,ab906cac97709bc8:1,ab9d6ecced8b2c34:0,ab9f000841fca40e:1,aba4a6e956abaa15:0,aba911db3a83bf19:0,abab45a9f181ac55:1,abad65dab333810f:0,abb53ab26327df44:1,abc0b3fbc061e398:1,abc2a59656773f98:2,abc97845e99badf3:1,abcbb77e57f30fb5:3,abcc4d54cdc38d6b:3,abcf612bcdf80a52:1,abd0cac87c1bf28c:0,abd389eb33f6cd7a:2,abd43e25b00a07cc:3,abdcef3e1034c99b:1,abdec408d121fd1a:3,abe203ff2b047f5c:0,abed784415747cb5:2,abf6d8460c894de1:1,abf81eb944a4fc84:1,abfa4ddd6282386e:1,abff4c9b943a740d:2,ac0681d042c7ee56:0,ac0a9a08d2f1515c:2,ac0ab644edba83b5:0,ac13813d32b1081a:3,ac214aa121e86b55:3,ac2414ca856959b5:3,ac279e7a90e85bb3:3,ac28a55f31c804b9:1,ac2949e565c20c3f:1,ac2aa930ce6b2ed4:1,ac403ccd83a00a8c:0,ac52b179477181e4:1,ac568880d932bf8b:3,ac593c68591fc128:0,ac5eab3950cddadc:2,ac681bcc115aadb7:1,ac72790a8648d745:0,ac78eb0ae8f46d85:0,ac7f5575ae997016:3,ac900c8947663664:1,ac914b94768ea97a:1,ac95aa95426fd586:1,aca50245462b8282:0,aca7eda101e588b2:0,acafb168e31c4105:2,acb0c38e54eb203a:0,acb6c4d6a4ed9537:0,acba9074eb669a11:1,acc1179b7935e76b:1,acc44bb1867d9227:0,acc79557592fba44:0,acc823b8d1902798:0,acca35998ad4bfaa:1,ace22dc549560c55:3,ace3d1f633c6aa6a:3,acf4e5f3f6ca5feb:0,acfd9ef8e273d38a:2,ad112f872ab82082:0,ad267eaec0140234:0,ad2941bbe0111afa:0,ad2ee804f8151d90:0,ad3e90681111fe5b:0,ad41b751e4b19a5b:0,ad42b67d67f40629:2,ad46b7c2ec4ed349:1,ad4a4ee3dea5af62:1,ad4bba458014dd3e:0,ad50d6184767f0b0:1,ad52bc49a5bdd789:2,ad62b400e62552e9:3,ad6a70fff01539ad:1,ad6ee56fae7ac75d:2,ad722b8a9812df3f:0,ad7937ddf90bdd09:0,ad7a9b948066132e:0,ad7c3b2dd3020d4f:2,ad8ae0565678b58d:1,ad8deca369c7c9cc:1,ad96de38a9933508:1,ad98e0cf80d4aaaa:2,ada106e3cafec83d:2,ada125f8bec358bf:2,adad75507f2d5753:3,adb1637d8c2ebd5e:3,adb2fc87427f43a5:2,adc31d8bddca90e5:2,add05e2e1dde2d15:0,adda68733338f1ba:1,adf616063ebcbfd5:1,adf722dd0cf25e4a:0,adfc802afb896679:1,ae00ae85b20a5c0f:2,ae026709c6367645:2,ae04e08bb43fa03b:0,ae0b22cc746c3bd7:1,ae0fb6c8be7b498c:3,ae19baa0d477bf56:1,ae1ed43c037f614d:1,ae1eeeb67c2671ad:1,ae2072e3fafbcf70:1,ae23a649c051586a:0,ae24ce57e69552ff:1,ae27b1a2c4b27595:1,ae2bced80a55530f:2,ae2f3aa99bf1b870:2,ae3a0279c7931c02:0,ae4029c5002df3bf:2,ae50050f78b21b1e:1,ae58290af4d45a40:3,ae5f3e24db779783:1,ae715fc119d9000b:2,ae7642d991702b16:2,ae7a155d8380ccf7:0,ae7dc73283a22a87:3,ae7eb5126f697dab:3,ae8304e1e9521e28:1,ae841bafc0b049c5:0,ae877155d08e1722:0,ae890961785ddc0b:1,ae8ef44f765fbea6:1,ae970f5f82465b61:3,ae9d1b56784da56e:1,ae9e4f25692ea19b:0,aea6cd80635b3068:1,aeac4e63b3dc49ea:3,aeb3157d118d9019:1,aeb69731c080a138:0,aeb6f6c7a8c18484:1,aebcc270d3b7880f:0,aec41b8b684753e6:3,aec5861eda1e65d9:1,aeca3f984daed44b:0,aed254506594a3e6:0,aed25cfc47742235:1,aed53a5d0f12cdbc:1,aed678d572ce162a:2,aed964b3938497cb:1,aeda529a62ab7c40:3,aee06b63f0979bc8:0,aee386158323c7f1:0,aeea26d99b2bf2fc:0,aeeeb03ce60aa152:2,aef28cb29ca7e9d6:0,aef36116fbc64bf3:0,aef76262ec5d4a2d:1,aefcfd130a8b58d5:1,af01f7efd1861223:2,af0ae69ef1fc6fd2:1,af10a42670a0fa7e:0,af1200cb03432221:1,af1b9c47d45303a9:1,af247399c64b52d1:0,af2632355ef33901:0,af270536c2b695f0:0,af306b7ec48253dd:1,af30cdbdd3803240:2,af312489841bcfee:1,af4cbf05a007ce77:1,af5750297c1a527e:0,af592e6bbb376b6b:0,af68932459968e09:3,af6f4dab45cf6e1e:0,af6ff1cb79e955b5:3,af7a24debebcfc1d:0,af80d4d4a7f32cab:2,af896b2b8b5353a2:2,afa29feb298ba494:0,afbaaec2df9a7282:2,afbbe6e25007fa69:3,afbcdd2e5969fe2b:2,afc279d2244b487a:3,afc5be9854f17299:1,afc76f4b2c66fff9:1,afc7ff39229a407b:3,afd1ee6b3dbe31d1:1,afda9afc37f73f56:1,afe10013097ea58d:0,afead17a19ae7554:1,afecae5017dad1df:2,afedbde7ba55d926:3,afeed76f0643ba00:1,aff64ca493454963:2,aff7305094fb2f45:1,aff82c0bc2edc715:1,aff96c243f379307:2,b002b31e5603248c:0,b004c3d8a9731983:2,b008d8c18f7493ef:3,b00c5192adc6c1f1:2,b010dd58e588b359:3,b019710748eb7fce:0,b023fbabc9902520:1,b048b17eb46ec91a:3,b04d39676cf4c5b9:1,b05255cfa64275a4:0,b07065536e589a0b:0,b07ae210f5a66931:2,b081444670106aaf:0,b0846f0b6287ca81:1,b085576eef73cb72:2,b0979687d1fa323a:0,b09d92267bad1d34:0,b0a7c6aec03ea79c:1,b0ac15e356bb4e96:0,b0b6dc7bc1b68f34:1,b0b7377c14391fbe:1,b0bbb01a9abb4157:3,b0c5b17ed2b4d288:0,b0ceac0cb119d62d:0,b0cee01aecef6cfd:1,b0d1ebf206771129:1,b0d34851ad971ff9:1,b0da1ebf690493cc:2,b0da3c37cfddbd69:2,b0e3cbc47089d991:0,b0e6ef40e365a5e0:1,b0ea3198b118259d:2,b0f00227656c7dbd:0,b0f2d383d909cac3:2,b0f676da1eb2502b:2,b0fffdcf64e489a4:2,b103a9f20749b1ee:1,b1098ac6dc3dfdc8:0,b10f6c82eaac6c55:1,b113b93bea9c1f81:1,b11557e64ad1176f:1,b123c86d0ae1aa34:3,b12f808ee4148a32:1,b13c674a8ef984cb:1,b13d42e3e5710b4f:1,b14208026fd7f6fb:0,b143f98fe2fa4938:1,b14d643a62592f0e:1,b15b2bd3f6982620:2,b15dfc4066c1e1fb:0,b167446913b60be5:0,b16bf70737072444:0,b1776710567433df:0,b17c53d6ff1b092c:1,b17d69f322d7eb2f:3,b18553a542552376:0,b19464288847efb4:1,b1a464613395cc03:1,b1a5443375a49989:3,b1af85a504b7bca8:2,b1b1a4b0260b1844:3,b1b1bbae7b3613a2:1,b1c1b17355103de8:1,b1c30c667185f3da:2,b1cf030a09b8123c:0,b1d8495928e15c95:3,b1d8e8347bf7c465:2,b1d9aa1f80cf01e0:1,b1daa51761883b3f:1,b1dcdfdeb9a62e8c:1,b1df5e8535e26d0c:0,b1e73453c9434077:0,b1eb980b7461a214:3,b1f379bff46202ca:0,b1fb27b8df660481:0,b1fbdaa8eda63dd0:0,b2126dfc65eadd26:2,b21eb61f0c5528bd:2,b22042de569ef156:0,b2293134c76a92d5:1,b229b3480cbefcea:1,b22bc1f2a8d7fc3a:2,b234da35d40257c5:0,b239bdb8028ddf95:0,b23f5c233e73d209:1,b242ad28fc565ca6:1,b248472c2129ffd2:0,b24e708296e3c649:3,b2527bf373482d60:2,b25782490e7b41d1:1,b25d7bc8ddf85e76:1,b264033decc3a1ad:2,b266f39bc56f4fd3:0,b27aa751f282a0f1:2,b27c0260cb54e3c0:1,b2843ee387c92ae4:2,b285b948aca274bb:3,b286ffc5d15cc593:2,b2992557aeec994d:0,b29deff6fd8239bb:0,b29e24e7130d72f4:3,b29fcc049cddfce4:3,b2a2ddaea03d30a1:1,b2a40dd77cd1592a:1,b2bb0457cf748882:2,b2c0d6e7f30440b2:2,b2c5c233fb64b72b:1,b2d0f7b052411841:2,b2d67f3e5ac66564:3,b2dae204614fd892:1,b2dcce5014811923:2,b2e33daa421ebb82:2,b2ead2fda28d672b:0,b2ec323735f10fd9:2,b2ec8a4de26116fb:3,b2ed55d56e77ac55:2,b2f0e8de529a0f6f:1,b2f7af81e07da49a:2,b2f8bf85e2a18331:1,b303e52833e42bc3:0,b3053eec25c21d10:1,b30af9ac9be06f9e:0,b30cca81f1f71b5c:3,b30fd0ebfefd7e94:3,b3105b6f7e2462ae:1,b31c8f7619cefbf2:2,b32112bfbe4e7d49:0,b330deec4e95e8b8:2,b338317b83caf7b0:1,b33a8a3a7e751d33:1,b35527b7b2488c65:1,b35a9da4f2f4e8aa:0,b36eb11472bb6791:1,b380778a3718d760:1,b383a68203763bc5:1,b3843523c43288fb:1,b38be6edda80828a:1,b38cfbd8a0cf5be9:1,b3a4b74145a9b1b6:3,b3ad932bc75fe4fb:1,b3aede09d4c48916:2,b3b0cdbea8dfbda3:0,b3b966b6c0b1115c:0,b3ba832e559d28ee:2,b3be273c1e95b811:0,b3c7fa599595b942:2,b3c8de8c9ae8aa5f:1,b3cb7f444a6863be:1,b3d11ae60117be84:2,b3d13e9224b958fd:1,b3d1893ec2469efb:1,b3d7ff392124af31:2,b3d91abde5e9b873:0,b3db94563bac375f:2,b3ddcacc038e0926:1,b3e254102bd0eff0:0,b3e7f0f4f91b0988:0,b3eab5c53a0e2dad:3,b3ecdec43d5351c7:0,b3f0db6e083b2c37:2,b3fbc2cb186e97ca:0,b404755685f7f462:2,b4076346e471ab79:1,b411fb8b3ac37503:0,b4207fb6c48a10e1:1,b42434a513871017:1,b42a3fe2865186d5:1,b42f5409d3daf79e:1,b4307c3cf9668f5c:2,b431b975d410669c:3,b43de64400c121d5:1,b4405ee5d8282b79:3,b443961d2fbbc9f5:0,b443f87a1f67b8cf:3,b44a91a9cdd36576:0,b44fad6d56f71769:2,b4544ff4ba8d2cbb:1,b454f5cde4bb533f:1,b45976919c5d7bda:0,b4625a4e4cb9341d:2,b46285f15e31ac3a:3,b46a55e0857ab427:1,b4797080a650ad27:3,b48699aa09f251e8:1,b48a27bb146a03e8:1,b49467e5871f31b7:2,b49e1273af93bbb3:0,b49eee287bf0fd83:0,b4a07c79f510a7cd:1,b4a8c7289e38c9f3:0,b4ad858a16da3a94:3,b4b0f827f7fdf385:0,b4bb8d79ab845870:1,b4bf9eacd7447ae7:1,b4c38049f8d494b0:2,b4cfaa4ef99d28aa:0,b4d08eb8c1f39054:1,b4dd7e67944770db:1,b4e80232ba15d4b1:2,b4e8e86609f8295f:2,b4ea55757cedf7f3:1,b4ee55272b192056:0,b4f6bdafb4e4f22f:0,b4f8b0deaf8eb0b8:3,b4fdd38c31734cd3:1,b4fecb8a324d1e68:0,b5090749811b32fc:0,b50980e85672e807:2,b50f16e4bd3c7d0d:1,b510e0dfe88eb573:1,b517e71ce801e70d:2,b5216642cdf8aa4b:3,b52a5f350575d0cb:2,b52ab0c2c8e340a2:1,b52ab1d3426f7ac5:2,b53a0f5d738a85b5:0,b53abf86e85d8ba4:1,b548ccc092b7a3bf:0,b549b4f47dd9e46b:2,b553a905796a44a7:1,b5546eaf9da56199:2,b556fe2125fd8496:2,b55e1ff87ef265cc:0,b56f4eb391d6f4fc:3,b571c74fb1f2ff5b:0,b578736e9a50a1b7:0,b581e457cdd4994f:3,b58230711ad8b4f2:1,b58dfd3f1fd6a60d:1,b5933137cdb65374:0,b594e8c6dde4d449:2,b59f7b90e1dc693a:1,b5a4ee666b0bc766:2,b5a88a39700bdb58:0,b5b0d9acffafe206:1,b5b1eb98e9ba389c:3,b5b8cb60c427583a:1,b5c11c09867064d4:2,b5d325b4c725212a:1,b5ddb27fd4d37b22:3,b5e01575fe77b1db:0,b5eb0a5d5f8af36b:1,b5ef08750b9ccbb0:1,b5f80d83d5df927c:0,b5fb4bad200c28ab:0,b5fcaac8b4a2b3c7:0,b602cd144ae7ec60:1,b6089313f79574d7:0,b60a68055c0b48c3:0,b613f5572a1e2072:3,b6150424c5d00fc0:0,b61a4506fdf522a7:1,b62797204271fba6:2,b632181c3d288f9a:1,b6327f699d426970:0,b6346a2d48dfed95:2,b63b96666e15c788:2,b63d9227de1f3352:1,b63fc8ea2ba40955:3,b64245fc7b4be0fb:2,b646f4e3355d225e:1,b64a549051545c5b:2,b64ce1c3cfe682a2:3,b65064d89a0214e9:1,b6556af3511ec4ea:0,b6562fa4732a1100:0,b65cd1ecf7bdc268:1,b6636f8f83ca0650:2,b6646093f107ee14:3,b666a0c626d4a94c:0,b670081554c524a4:2,b671b663a0e59707:0,b67657a6c4e18222:1,b678f29a86c6cb71:1,b6809d951c94d64f:3,b681b9b8bec42c60:0,b68d53d0b53be08f:0,b6960e56eb8056f5:1,b6968b33fe5c6e39:1,b6ace1a695b71b27:0,b6b49b71aa85e634:0,b6b62ec488eb523d:1,b6b6f0e721ba5a27:3,b6bb84da4e1699ea:2,b6bd389f66b2eded:0,b6bd7035a89fef15:2,b6c063fbdff898df:1,b6c24923beb3c2a2:1,b6c2d85249a02c60:1,b6d4af3b94cea45b:0,b6dbcc889292aef3:0,b6dedd8a810569e6:2,b6e04b3e07f51a3b:1,b6e1c81a2ca56c73:3,b6e45657086bc060:0,b6ecff9c557037f0:1,b6fb1906f855f6fc:3,b6fbe3501edb557d:3,b6fc03c06a272c0b:0,b6ff630287f7047b:3,b6ff92bacb1e0ee3:2,b7079fc2680a129c:1,b707b11a3533de13:1,b70bd14cc0338075:1,b70c39c641080aef:1,b70ef4c9010cecda:1,b711a078ec149007:2,b71e120d3fe9f3d8:0,b72ca3eef8708ad7:0,b72e570def2d5f69:1,b72f5e90ed57f572:0,b732bd1691e21c1a:1,b7358f191aba337e:1,b73a83a607e10bb8:0,b73b22a407411cfd:0,b744e8f220507cb3:1,b7478a15de43d451:0,b7581057f7d485c8:3,b759787208dc1444:0,b75baaf1b69a4bef:3,b75e45ee7875035a:0,b76098e372d1541d:3,b76360a3c3f5dfa7:3,b768c9f7d3b238b5:3,b76e79f8c6100012:1,b76fcbbf34430321:1,b77265422fbd319f:0,b78018c3b4074782:0,b7866cbb121acc86:0,b790005a22214637:0,b7925e76adcb928a:3,b7937bf0ba6e0215:0,b7963b279de6b59b:1,b79fe353599dcaca:0,b7abe037df6e0974:1,b7bf20e8ee43cd2b:0,b7bf7490f45ff262:0,b7c12160ce0a7cd4:1,b7c224a90eaddeac:3,b7c9453b39c991d9:1,b7cf142a2430e80c:3,b7d5dc36f684b272:0,b7dcb3dc542f3cf0:1,b7e2001482abd8e9:1,b7e28830e2d0a1bc:3,b7e312bc5c8c46e2:1,b7e77b1dccb3dff1:0,b7f51732bc4f2cc5:0,b7fdc2e0b2f4cb43:2,b80963cf4737cc92:1,b814c344419cc35c:2,b81c28f81198a21e:1,b824bf0b361d5db1:1,b82c73a1767ad684:0,b82fe421585608bd:2,b84b7e9c6882f832:0,b85d5916701dce15:1,b86025c93f5aceb5:1,b869c112f65e44c2:3,b86f79376f6a9703:0,b871d66b2b49145c:0,b87d1e11663a58ab:0,b87debcb81e15f60:1,b87e401e18650f26:0,b892967278f63cf7:2,b8933e82392abfda:1,b899e5b497d25b92:0,b89b16ebd9359c54:1,b89b57d13145b97e:0,b89d550a81fcced5:3,b89e49e623d6bc61:0,b8b2c44816cbafa9:1,b8b9862aaaf00d53:0,b8c03b4e02baa73d:3,b8c0dc2c7228453b:2,b8c3aace9d59ab4d:2,b8c805d3612dfb86:1,b8d06c26cf100dc3:0,b8d190db0d0436b0:2,b8db1625150748cb:1,b8dda44205946827:0,b8e8430431cbab44:0,b8ed7ad7ce152038:0,b8f15144be7cd5cc:0,b8f2a156329b5623:0,b8f7abf80a6584d8:3,b90fc04a8b3f4c6c:0,b9163dec1fb11ada:1,b9188805b0ca63f4:1,b919677a819daacb:1,b91ae009745f1859:1,b91d5885c836f41d:1,b91f9732b74a5dcb:2,b9237b53581eefd7:0,b930de0c5b48e6ad:2,b93ba359e9611400:2,b9431e26f609f303:0,b94464442612be43:1,b953292d08f06cec:1,b9545c70508ce992:1,b9565dae87f197e0:1,b967e491472e5dd8:0,b96ad29c4f4c7f74:2,b970736d0d7923f3:0,b97367d83a243280:2,b9761c5793ac3689:0,b97de55add58c52b:2,b981f12754d0cc10:1,b98e5d184294e139:2,b98f3f0925ab56be:1,b98f587ce05913aa:1,b992ff5df17344be:1,b993143e15a6f6d3:1,b9944b74da161217:1,b99fbc6a832cac9c:2,b9a92dcb7b22b6b4:1,b9b048105142142b:2,b9bc9dcd675f0434:2,b9c1444498759752:3,b9c855df01e81460:1,b9d15dd78a1a02a6:1,b9dd4f9600f7e8e2:1,b9ec4e99039ef50f:0,b9ec5b554f9a02f0:0,b9edb7dcdb3c5949:0,b9f8b747a7df7207:1,ba0900822517b8aa:2,ba0a5ee166d2b04a:0,ba0cd131ecb73f95:0,ba11200270774f46:2,ba186d0e400bc624:3,ba1ab683b1b9f68a:2,ba24039416126de2:1,ba3063aa4dcb7bf0:1,ba3158a61a4d5b85:1,ba4108117f2b333f:1,ba451f682b9bb784:1,ba46c757d5ef9359:2,ba4aff01d7830516:0,ba4b8600f012c2df:0,ba4c790ca70c5659:1,ba503dfab788893a:1,ba59605740c1761b:3,ba6ad03c5346aab5:0,ba7366459e4fea7e:1,ba79ac86adc8c0ce:1,ba7c62a35a7087be:0,ba7fc69dbf5585da:3,ba8763205047476d:3,ba8bd29a778e4022:0,ba8c9f68b99fa43c:1,ba8fe9685db47aeb:3,ba9a2f0d21ed158a:0,baa4f9ca282face5:0,bab3a41414e18249:2,baba41aa3fc801cd:3,baba611609053a7e:1,babcd810a173dac7:0,babe42e2a26d82b5:2,bac5ff9c74af0864:1,bac790021ca59bac:1,bad8e048e23dd526:1,bae28ef5069b0ff9:0,baf4bae3a02cfb8b:0,bafa0403274576df:0,bafcb3f14c3d148a:0,baff45c7d029c8d0:2,baffd69a844cab01:0,bb021f66fa6e527e:2,bb131dd79cc951db:2,bb15a838b13ff5c1:2,bb1792dc90ac14eb:1,bb1f1e559a2d4c56:1,bb2b617355c75643:0,bb2f075462e0ead3:0,bb3026eb42995332:1,bb5ef2c8c02dcfa9:0,bb6a848f1f58450e:1,bb6b79d1dedf455e:1,bb6e964ada85d2f8:1,bb7c4ae9e686dc05:1,bb7c99a240647689:0,bb85399ee9aa1c97:3,bb9025a25096055f:3,bb95d0fb8d3c46a1:1,bb95d190875ed99a:2,bb95f437aec676d9:0,bb974d455448cd1a:1,bb986ae881928713:0,bbaaaf2a93745288:3,bbacd08a7baeeea6:1,bbb50f082fadc7f6:1,bbb9cbb68310acd4:3,bbbc2002234e69c1:0,bbbf091105591f7e:0,bbc6423875ecea3c:3,bbd2e377953c4361:0,bbd54f48ecea7458:1,bbdc19f4dcc51aa6:1,bbe2c356946b6f4b:0,bbf2ffcf09f92ce8:1,bbf470c34eacf59f:1,bbfcce76952f5a92:1,bc0033401f00ecb5:0,bc0d159c13fe39e5:0,bc34be241846de97:2,bc3a53c7a5e6d9d2:1,bc4119268dc814a5:2,bc4cbed7f1f049e8:1,bc4e8f02a83e1889:1,bc5889e5f9db846f:1,bc5a1e4ba5f85d4b:1,bc63503e6dac4664:1,bc8166da69ffc866:1,bc8795eb3159a045:3,bc87bd30084871f9:0,bc91778ab3c02bc9:1,bc97ae34b242e492:0,bc9fa84e6528b858:0,bca07fee6ef6f1b9:0,bca15d5f0e2014cb:0,bca207eff75d8ce6:0,bca387d8c198d320:2,bca9cdb3c4aeb728:1,bcaa5f2e36195f75:1,bcae907d3f9777ff:3,bcb08d95766d6061:3,bcb15112f0f77de8:3,bcb33083038b6ea0:0,bcb3ab97bae9e768:2,bcbc2b65060b94f4:1,bcbd32bb932318f3:0,bcbd6414ce8fc891:2,bcc107061c76507e:1,bcc56520890a1e27:1,bcc5857f5bf74028:1,bcc5d1f506d34a0a:2,bcca43bbb311f7c2:2,bcca5048a1f52b25:3,bccab9439a8a5df9:0,bcce00e96443f7e6:1,bcd33c8e56499939:1,bcd73c138ebdcb66:2,bcd84f980ebd323a:2,bcdb6193ee708f45:0,bcdc7bbe3af115f7:0,bcf511bdd9109edf:2,bd11e523d572455c:1,bd137c5503742969:1,bd19026b63c7eb58:1,bd1a9c3f7b64015f:1,bd1bdba578efa7c7:0,bd1bf4e476eaff00:3,bd1d68871c5662e8:0,bd2165494a186275:1,bd23d17297124d36:0,bd25d3aa62c8d5f0:2,bd25f391c917edde:2,bd27ad9b52e8ef2a:0,bd2e7556289128b2:3,bd2fa7b185edc1b5:3,bd307e33e9d9bc27:1,bd3cd1b761e365df:1,bd3e1a5f5cc0b311:3,bd416c9258c5bb28:3,bd4b38df2649a57b:2,bd4cf507d8ad7d72:3,bd4f0324403b3771:2,bd4fdf06042307dd:1,bd54762eae4fd305:1,bd574f33ed195f64:2,bd57e4ba24322f7d:0,bd5b5f61837dd13a:3,bd6045a43889b259:1,bd6ae47d8422c98b:3,bd77df43b00ef388:3,bd7fe7eac41d20d2:0,bd87090b08e47806:2,bd8d586bbcc6d157:0,bd8ea5e65b7b8185:2,bd9a0d57517ab025:0,bd9a82b4b175021d:1,bd9c6deb17042f96:3,bda4dde28ac1c5a1:2,bdaf12ee593a4021:1,bdb3b223c19fa47e:1,bdb7169f42375e01:0,bdbbe0c46517e929:0,bdbe67d5359aa024:1,bdc5fccb30446118:1,bdc9b769e654d758:0,bdd80271005d9eff:2,bdd9570f124ba707:0,bde4a03b62ba92ad:3,bdeb7a972bae5fa6:1,be151b9703ed0165:1,be1c0b73817d0844:2,be21c5e96956b82a:1,be25345f632820d7:3,be260bf89c1be193:2,be396fb4db62c63a:0,be3edf7d77586cf4:1,be480e3dfbbd7b16:2,be4e82bc557b20ff:2,be4fee890e2553b2:3,be5e318d8c8b6af8:1,be6287f50ae36bd8:0,be65aaa1acf0feff:1,be73766ec0139536:3,be73cec709d1e5c3:2,be795cf7e5337507:1,be7d0524a133410c:2,be86e6b00cb25f0e:1,be89b29590560178:3,be9e45beb57f785f:0,bea00e1cb1fdc105:1,bea037b45a9f63ed:1,bea508c6026b63a6:2,bea67b839f650fda:0,beb1af49bf9f219b:2,beb39037ab4d52e7:0,beb7b7301da63337:1,beb8ceeb02de7158:1,beca1d2dd11fb593:0,becd9748226600d3:0,becf6f04bbc208bd:0,bed1c80faec20223:2,bedf4ae8fe8c81a1:0,bef22935a4026f65:0,bef62583848b5198:3,befa60bd898e8150:3,befbbfd38cdffb34:1,bf02c69ee012842a:1,bf03801c7d2e6190:1,bf04a1da377d9d49:2,bf076405a875c3ac:2,bf10a90ad6ffee0d:1,bf1b3f831b057af4:1,bf2035b171d461f5:0,bf20461e45a3749d:1,bf2088e8475c7749:3,bf23f6fa4a536bd9:1,bf24aba48d70e0f9:1,bf287a314bf11e3d:1,bf312982963e7a48:1,bf3df68f5afc9e7a:3,bf3fc4fb3257ab87:1,bf46fd62b6859091:3,bf499c031410b944:1,bf4d8834026a128d:1,bf506e4c0c53e46b:1,bf50ca0739c1f904:1,bf522b0a8db90d0f:1,bf5fdc918e39d85f:2,bf653b9c3ca4a8d2:1,bf678d395258781d:2,bf6cdfca5241bb55:2,bf703dcf9497c18d:0,bf73240c6ef16ab2:1,bf768469dc35e3d3:1,bf7e70445a07df32:2,bf891018ab867a33:2,bf904fcbd7b91700:3,bf940ef2af96b5f1:2,bf9a28cb762a8bda:1,bfa2a0589c0f97bb:3,bfb313deedfeb6ed:1,bfb3234e5d9e779c:0,bfbb8ec2f287fe0c:3,bfcf76622dc1555b:1,bfdac1f6592be272:2,bff0263ab2763396:1,bffba5d5ceaac3e9:1,c00647fcc94cfc27:3,c009d4fd313d9874:1,c00ead73b0801b3a:0,c011f1fb3a047e95:0,c020cb168d60d13a:0,c024cdfd36b7e496:1,c031f69658d1cf3c:2,c03a0c9305b4ee73:2,c04b16091971b68c:0,c04b32f56ee89ed6:1,c04d9b11ddc47875:1,c05b80e3aca4c269:2,c065255942b7c0b4:3,c0658ef92e04976c:0,c06c9340abf99b26:1,c0719ef02fabcd1f:0,c075426bf574ee0a:3,c075e8015c5a0b07:0,c07bf0880b1b80ac:2,c087c9e378f33f49:1,c08fd3d44a24bff3:0,c0913852ad39b1b0:2,c0931a86b6567c79:0,c0981d8c187749d7:2,c0a04bc2226938ee:3,c0a78d86b9a80935:2,c0b17a169e8a5893:2,c0b73b773759933c:1,c0b81164470d1133:3,c0bd91d412ddffa1:2,c0c15d7cfd23abd5:1,c0cbef3a52bc5066:0,c0cd9bd146497ac1:3,c0d192aa12c1b82f:0,c0d43522bbbbf042:0,c0dfc8cab897a26c:1,c0e7ff3fa27b51d6:1,c0ebda28ad8d7f91:0,c0f2efc01de07fe7:1,c0f32e12d70d80d0:1,c0f40941b89319fc:2,c0f43fabb9965049:1,c0f8090bd84aac48:2,c0fcbaa824b4202f:1,c102191700552990:2,c118a100dda5c7c4:1,c119d9eba9694f1d:0,c11c589910f5d261:2,c11da695d31bcb92:0,c11e365a5ea5bcf7:2,c120a4951947ae8a:0,c1265e4fdbf9ad0c:0,c14b589927aebe1e:1,c14f0c0a313397eb:1,c156c543430acf38:1,c1603abbf383716c:1,c1696934996f7560:0,c1721e459607eac0:1,c17f75de5f262f21:1,c17fe19dd54a5222:0,c1804a9fdc6ef37a:1,c183026523e6ae08:0,c1841ebb868341dd:0,c19154c794b4f517:1,c198ace3b986fbd9:1,c1a59469fd400118:0,c1ab2b09d27cc349:2,c1ad551c7a54dcad:1,c1b3942a8b2ccd00:3,c1b39b80e75c3eb6:1,c1b43eda445a01eb:2,c1b71306c490bf8b:0,c1b8f388bd448664:2,c1bcf7b62937727b:0,c1bfd7c801191030:0,c1c3d2b9eaf54a14:2,c1c519da5efa0d01:0,c1c8bfcb381fe34f:0,c1cb333a5154690a:3,c1d9cdafe590498b:0,c1dd4d076879be12:3,c1e60ae30ed613d8:3,c1e8ada3d160333e:1,c1f0a048c7e2180e:3,c1f2017bb828e2ce:0,c1f24ec1effd8ffa:3,c1f48c7ac029dc34:0,c1fc4f3b897272ac:2,c1ffa73ea6745cf6:3,c200586a8b146a4c:1,c209b4e37ebf6dd6:0,c20a1dcdbb942b1c:1,c20a593f5ae8f271:1,c2104612459f1aa5:2,c214a37ab2c3c52a:1,c2206a509367eb25:1,c22329f1abac77fe:2,c22645684cc77163:1,c22aab513ca453c3:3,c238c3e287494b3d:1,c23b8f8319310e1b:1,c24f7fe9270f002e:2,c257f2e43818a97f:1,c25d23dacd97e7c4:1,c25e633c5d98c652:0,c2790358e34c2cdc:0,c279e309ae8274fe:3,c27dab0c6f4b4645:0,c282a4111662f717:0,c28359880ddd6132:1,c2894e0b7556825f:0,c297b76d2539ea85:0,c2a051673f7100c2:0,c2a4c3f2b040242f:3,c2c85b9896d5f463:2,c2ca462c0f8798fb:1,c2d33ebf4e9e649b:1,c2d803312864dd47:0,c2dd62acb8bfd151:2,c2ddc5cf4e8c58af:2,c2efb07f81fbdfc1:1,c2f146e4aa23e5ea:2,c2f81eda09c45bd7:0,c2ff2c7a4eaa5956:1,c3062f6f0b051533:3,c30b2fd4966e0849:0,c30f5a9d9cec00cd:1,c3146bf4414b711e:2,c31cd2a78ba6aa86:2,c31d81ff38a63a9e:1,c3218e9d1dc5139a:0,c32347f2692383c1:1,c32759d5e5c60862:3,c339db53f8480ba7:1,c33a071e3343eb60:1,c33b3b6c041a3de1:3,c33efd5ace250f21:0,c3449e684416022b:1,c349ee91c752a01a:0,c34f37d9301a48d3:1,c3502a7b1ebcd012:0,c354e238cf47ea2e:1,c355a0d7a9a9012b:3,c35684e5a9971e5d:2,c35e958e0fecfffa:1,c36b9c320e569119:0,c373971e05d728ed:0,c38122b826955468:2,c38e3a0aee6b9135:0,c390d98763a0b33e:1,c394554378533a33:0,c3a46c6240687d3c:1,c3ad92855cdf1423:3,c3b13afe0f765460:2,c3b2324a844b9cc6:2,c3b3f58f954f445b:3,c3b6bd0f1e1c617f:0,c3b8fa0cab4308e0:0,c3ba8e99ba884d2e:1,c3bcb87755e0cb28:2,c3c47e254433e4fc:2,c3c55255253e5097:1,c3c93d6a6b1aeac1:1,c3d0791f3fa38b72:1,c3db5f5fcb8522a6:0,c3eaaefe2abc8750:2,c3f3e2bf9a8b7443:2,c3fcee07fd740235:2,c3fe5e6529614aff:1,c41c1b77a3429bdf:3,c4201d463d338f89:0,c424a1237732a89e:1,c43045aae8cecdde:2,c43136179deb9d30:3,c431447d86ceb26f:0,c4329d6a98819007:2,c435ea7d6d700e79:0,c436c9d2475eb302:1,c43ad85650ff6b63:2,c442ce0eb9b6a985:0,c443c2174e04944a:2,c448980bcb31ca0b:2,c44c3482f7c6ca00:3,c454a9af0a69a53d:1,c457c64557d3baae:0,c45db8264edcc410:3,c467db2b425354ab:0,c4684106c77df2a6:3,c470755c6b567433:3,c4aaad4b70561523:0,c4abe1a3f4b26cf0:2,c4b5998c721c42f4:1,c4c143374e27db1b:2,c4efa7bafa2e88e4:0,c4f2abd8cf8cc78c:3,c4f8b464fc8c066f:2,c4fb1ae0642775b0:2,c4ff05da5093acd1:2,c50149020edccde6:1,c50463b06fb4222e:0,c5052dfd1ba2b7f2:1,c505a008656bbc3e:2,c5065615c9c8b533:1,c50eedf29c7441b7:3,c50fbbb9a2140474:0,c51db07c7dc6c679:2,c521150547868b34:0,c523a97e86754533:1,c5272569bd931948:3,c52a79048a4b07c3:1,c5304797d2945e25:3,c531679d95d7c2ce:0,c533b8ac3d527b72:1,c53806bd3477d33a:0,c539a0e865dea60a:0,c53f6816a84c8fea:1,c53fa6f47ba8604e:3,c5411f742b9fd154:2,c5416b552259dd07:1,c547e1ec6e439587:1,c54b0c557200745f:1,c54b4c375ed09067:1,c563656a007cb085:1,c56441f65b2d8bd9:0,c566d89a8e221d21:0,c568acc4277febb5:3,c57b90bde60bea68:0,c57caf317c395e64:1,c57d3426ed56c6d4:1,c58a7bd9f172fbb0:2,c58ed93205668af9:2,c5913821b11158c0:2,c598ea2fd11b76c9:1,c59bbaf0d9521503:1,c59cad4aff26d3e7:1,c5acbb9eaeb73dec:0,c5af2df6f6b83ccb:3,c5b28aa3312b3b76:1,c5b946f4ffc60dab:2,c5bbf6e228a65be0:3,c5bd455522031a77:1,c5bd594062cd2b99:2,c5bd9b2cbb0af256:1,c5c17fa56e86a246:2,c5c808d91a2bc82e:1,c5cc46c81632b290:1,c5cc8726849bffe3:2,c5d5dc61665b7355:0,c5e2c8387cbb3cf8:0,c5e4174154e2b6dd:1,c5e43def4321118f:0,c5ef26cbf1de6813:0,c5f16e65345f96ac:0,c5f1773f352a9eb1:1,c5f2cd8daeadd1e4:0,c6036b23b403b5a0:2,c6052c2f99ac2c1f:2,c6092327e71be949:0,c61092e8fcf1b2be:0,c612601e72f5e224:2,c61ac95e594763fa:2,c61e35d553876cc7:1,c62198fe52fe58d6:0,c625fc1c87d13594:0,c62a8ec1571c0807:1,c62cad5467b93391:0,c6373333a296a6fb:3,c63eab0433fdc197:2,c642444ef34d1613:3,c644f252423fc21d:3,c6457958aeca3a9e:0,c652434244a2b2a2:3,c656afd8a3c342fe:1,c65b9b87fad0825f:2,c6660a1cd725d2e7:1,c66e895d4c58964a:2,c67848273ecd5251:0,c67876aa968cb3bb:3,c67a6e1e6f96a157:3,c67c6ac2e32a66e2:1,c67e1194a0abcc43:3,c683bfb108819771:2,c683fd05fa78d674:2,c6847ee5d9dc843c:0,c684a2cf99fff8d2:3,c68fa356db4ac010:1,c6942ffdb75842c6:0,c697296389c47375:1,c697c5174aac5888:0,c69a86e230e724fb:1,c6a53a4018593160:1,c6a6e8858ff67d9a:0,c6a847aeeb206efb:1,c6ab561287f18ff0:1,c6ae5db56fbcf70d:1,c6bc713e8bd18395:0,c6bc7b23150cd45e:3,c6bf191051ae4c97:0,c6c96e78f2915ecd:1,c6cb226a09290204:3,c6cc3abf9f10d3a3:1,c6d04fee6f40a6f6:1,c6dd4bc900017422:1,c6ece93a9d44cf08:1,c6f3f5d7185e98bd:1,c704cc09f0ae21ad:1,c70bd86dab2f3387:1,c70c8cdd954ddf7e:3,c7154b280aa5b177:1,c71d628af1b23a05:1,c71e7f3c243dc6de:2,c71f927f3925000d:1,c7259f72bacc0863:1,c72ce4d42e802884:1,c7351acfcbf01bd3:0,c73c8d162900b31e:0,c7545a17eb1bc965:3,c75868f95231e420:0,c76078f6f740e844:1,c761ef3cfb665be7:1,c7675fc1e5e7bb75:0,c76aa0de7170b722:1,c76bae7009136cdc:1,c76e4484a612b103:0,c7753768451de261:0,c7772990c41a8c8c:2,c777316f3ea80e49:2,c77dc91efbf87cf4:2,c7891c4668712e3e:3,c789da48e16f4da7:0,c78dcb042b407fc6:1,c78f72b2b2a25eb6:2,c791d9b99b466c1c:2,c79450548469c916:0,c79dea4f12045ec2:1,c7a7c4df0c7e1058:1,c7aafd975283acc7:2,c7ac0caf3ce22be0:1,c7b36454373abfcc:2,c7b650dc317a4248:0,c7ba9fe251cdcc25:2,c7bcac0a0d4d7213:0,c7c251472c2096c3:0,c7c45f2d3f765fe4:0,c7c4cf87367ca45c:2,c7c4de868fd3bde8:0,c7d84f49676bbcf2:0,c7de84a6e11242bc:0,c7e601f2214c3bcb:2,c7f8addb28a04b9c:1,c7fa58c6cda881bb:1,c80751df7db24ee7:0,c80bc3d32f45249d:0,c81a2c5f30211c7c:2,c81e3466e984952f:3,c81e4c3038ada750:1,c82baa96ebf7df55:1,c82cc884b9def826:3,c83141e37131bb33:1,c83417fb3155736c:2,c8345dd09c76d84b:0,c83e1bea3b882b2f:1,c8497d2ca4b0307d:1,c84d456a58748d42:2,c84d4fb604c1ff89:1,c84ed8920d1a53b4:0,c8597f65600a1901:1,c85c70c0f7c248c9:1,c85e48d06f1f7ac5:1,c85f663c42c0518f:1,c860deed93509dc7:0,c8620924e7b796d7:0,c863313143c1e83b:0,c865a59de4acc9d4:3,c872deb51b658937:1,c8747334cab01d15:1,c879d7e65ea90230:0,c87c5b2847065b3b:2,c87e372f83fb8e89:1,c884c1f2157a78b9:3,c8866b69153334e0:1,c890951ba7bd8c2a:1,c891a5badf4318a7:1,c892d2744c62f047:1,c898609506e99911:1,c89f9f5a1ed88995:0,c8a182080b0a3762:2,c8a2ade37aaff021:0,c8a2c4a41970ed76:1,c8af69c1751d19ec:2,c8b4b468444104f1:1,c8c49bef0474bd8c:2,c8c62be59605ebce:0,c8cb2b334ca95f72:3,c8ce0752ab25cefb:1,c8d177b6418a02f6:1,c8db3fe24e8793ca:2,c8dcb3505300ec28:1,c8dd99781036ff8c:3,c8e5a5289681e543:2,c8e6a389364a4b3a:1,c8e6f464def79324:0,c8f11cc8353506d5:0,c8f37286da221126:2,c8f82220b292d356:2,c8feec048f89f90d:0,c9071284975beeea:3,c91ba40b6ed4c548:1,c91bf9b4b4d366be:1,c91cb880e13ea273:1,c9214aad0de1d1cf:0,c9226c0a8ffb7d39:2,c92850db11bf8a1e:1,c92bb6b08cd15641:1,c92ec4f58d9bef20:0,c932e19c6f2548f3:2,c93313aad8d8bc67:2,c939e64786aea85e:0,c93c27bc09850005:0,c93d71452de6cf54:0,c957236d68342ec3:1,c958112d94485fd0:1,c967216085c8648b:0,c967c942dc6e39c0:1,c96911df331cac55:3,c971cb8ddd935ee6:1,c97bd62d0ed35de3:1,c989dcba31de64a1:1,c98c16634cd57246:2,c98e7e1aaa7bc7e6:1,c9903d8389fb90d5:0,c9931f9c4a5dd937:1,c9977af067e2919a:1,c9a44784d1f3e440:0,c9aab2617f7a6aef:1,c9ab99265f8c8cb7:1,c9b1bb3f332bed45:3,c9b530706de8e70c:0,c9bc02c63332f3d2:2,c9bc0bfdb013730d:3,c9bd9b86eca31b8e:0,c9bf842cb28290ad:0,c9c36b08e421ac74:1,c9c3d67d6b9543df:1,c9c85dff675d1e95:2,c9ca4d254279b06b:0,c9cea261f4a93999:1,c9d0fe0c35c1fe25:0,c9d3ac4211dbd15e:2,c9d727355f3eda33:1,c9d8255f8c391c8f:1,c9d968948610fc56:2,c9dbd64faaa08c9c:3,c9de7e652d9ebd17:0,c9e0415fc24059f6:1,ca066cace3bc92b8:1,ca06cf1299a4199e:2,ca09d9714610d959:1,ca17fc5be0eb2098:0,ca2bd4d566cf3f8e:2,ca30a87515e74247:0,ca32e50927498bec:1,ca38df37f79e820e:3,ca3c607a7367c6d8:0,ca3cd183424d5dad:1,ca401404126d5f37:3,ca4a0558d8f3af4d:2,ca4cea899a70a27e:2,ca5036052473f5e9:3,ca5186ddae7a2fdb:1,ca596ff513c15ddb:1,ca5ab2226a692124:0,ca5ca92036f0c8d6:1,ca608bdcce00a451:0,ca64fd35c7ed1c09:3,ca7264b9feafc747:2,ca7450db6a5da1fb:0,ca7c74695956dc50:1,ca7de78013be53a8:3,ca825798da2fce08:2,ca8689d15bb1f511:0,ca946e251804a95f:1,ca977f7eae7a2125:1,ca9d07eec42ca25e:3,caa24bc6d350a266:0,caa7f6fdf43663e9:3,caab1d104331311e:0,caad7954a2b605d7:1,caadf102eea2b9e3:0,caaf481f4ef42d37:1,cab873b2ac1c4ed3:1,caba5057d8d27afe:0,cabaf5b610cba915:1,cabb1d04620ba1a7:1,cabc048f3f292a50:3,cabf9490167fae89:3,cace8cb48944cf88:0,cad43d7b004553b4:1,cad9d324e47cbec9:0,cadf9fcf2778fbd4:1,cae5794b13cb0625:1,cae6767b9ddae0ba:0,cae954235a88f371:1,caf1f7b4a5b6f5db:1,caf2b3bba370bfa5:2,cb021bf22526dc9b:1,cb0539b312a2bf51:1,cb06d1bd91279703:0,cb0b5b57acfc519f:0,cb0f8fe9df04c230:2,cb102e0d9830462d:2,cb11ba4e41b81eae:0,cb19a306b7887752:1,cb1ea4276e1d4a06:0,cb212328d22a1636:1,cb23a5a7bb46d8ff:3,cb455ffe6dc247e7:3,cb53b928581c4daf:0,cb57e104b75dd9ec:0,cb723d3bb1f77fff:0,cb762fd239e1f03a:3,cb807ebc59733e20:0,cb81692b7442f9f3:3,cb82cb01e190951e:0,cb844308b4f620c6:1,cb884d4b070b5268:0,cb8df893c7b15637:1,cb8e41b913ad3f17:1,cba0ce566f7eba12:0,cba764d2c9c143a8:0,cbb613d002e8ae8c:3,cbb9749cbaac14b3:1,cbbd33978183ef7d:3,cbbf0cce04ec6ee9:0,cbc722d655bed0c7:1,cbc97ed498daba08:0,cbc9f1cb044f1f19:1,cbcab5b040724202:3,cbd7616a81356bcb:0,cbdb0b28d1a13d9d:2,cbdd8ebc1560892b:1,cbe0fef4cb32d839:0,cbef38a52e0eb10c:0,cbf8cb2067bddd80:0,cc008544e2c7c198:1,cc069eaa7a05a371:3,cc08eee16846ead7:1,cc09b42fe2b6ae6d:3,cc0a8ea52112c343:0,cc149f19c5509a2d:0,cc1a6a7cc1884c12:2,cc2469e2dfe47d51:2,cc30579e29fe8fe8:0,cc31edbe59f0a4a7:3,cc4349dc98b7c47c:2,cc4b15a7dab75ac1:2,cc51b245491466d4:1,cc5994c62bc4422e:3,cc5b460a1dd5e35a:1,cc5b64bbc23dccb4:3,cc647735e2762730:3,cc68b19e8f6c5f34:1,cc6a6821b1e70a23:2,cc75d9115cb07f40:3,cc79a90757962d72:0,cc83cdee6125e9ec:2,cc8a8d52c7ea4c44:0,cc96034592fb6f3d:3,cc97f04352d4cb5f:0,cc9eed429313396c:0,cca073187bb178c6:2,ccabdf1bc9b417fc:1,ccb0fab002699d45:0,ccb4ba52060d64c6:1,ccbbfb7843615522:0,ccbe217afab7fea6:1,cccd45a860c7a03d:1,ccda294894fbf191:2,ccdb372eca9c94e9:1,cce1023bf1e881d4:1,cce86b20c6bff8cc:0,ccecb20c66a053ed:0,ccee46e763ed99db:0,ccf083461f5311c4:2,ccf19c1b6eec3626:2,ccf683f9dea6d04b:0,ccf866f12ffad65b:0,cd020762a39736a3:0,cd09144e33735df8:3,cd0b12f86402e955:3,cd0b9b3178547159:0,cd1c899cbcdb0c93:0,cd226ed7950c514d:2,cd2795328d1ead88:1,cd27a3324dea74a6:2,cd2afbd832ce9012:0,cd36d69987a0ccbc:0,cd3873670571157f:1,cd41e66a856bcd7b:0,cd42964ac7072329:1,cd42d4be7afea10b:2,cd45048ac350cdb2:1,cd4d568b3a5cdfc9:2,cd511c4793d7831c:3,cd5694cb43131f60:2,cd66e2dfd7c6b135:2,cd68b8b5e0fa82aa:2,cd717d65eb5e16a0:0,cd76ad8c156f2819:0,cd7b48a3ca5d1ab3:2,cd7c083b749b84dc:3,cd7d00bb2f7fb089:0,cd7db114c8e67bb4:0,cd822dc13fa3f6c9:0,cd91f97df2fa1bcb:0,cd9436d8945db3ff:0,cd94a9197fe3acb0:1,cd98a6e238ee6156:2,cd98c1f0426e5f3f:2,cd9cfbcb8fc86711:2,cdaaf7f60a13bff4:1,cdaf34bed182e3c0:3,cdb72158070aca90:3,cdbdab475d71baf2:2,cdc538b122394708:3,cdc8f5cb39b090c2:1,cdd231e5a33d64dd:2,cdd567bf358c1f4c:2,cdd734f1dca1aaf3:1,cdea3f82e11f2fe0:0,cdf2c8485d0f2d15:2,ce035b68f11331fd:0,ce08ab8f112e429d:0,ce0a34e4f7f5ecd5:1,ce0a7568bd79c7ee:0,ce11769665d24bac:1,ce2f1914d6067c03:2,ce3352a072d81f97:0,ce40b98d0ba9d5b2:2,ce4454f6f4c22ead:1,ce5c63f5a1936f7c:1,ce66e9f2469d6569:1,ce6a29f36546f303:1,ce6f27e04aee6cfc:1,ce75b72eba3d5173:2,ce7ae4aba171255b:3,ce829f6b4b365fdd:1,ce85b2c98cf023be:1,ce8a846d4b34df95:3,ce8ad731efd43c36:1,ce8b185945171b6e:1,ce8d7b18525f8ced:0,ce940a9038818b7e:2,ce9c85df534a4dd8:1,cea497b981f268e7:1,cea550d5b6fb353b:0,ceae0b5bc6e7c5f8:1,ceaef5118124acde:0,ceb30860009e7147:2,cec29b6177412108:2,cec63f57e024205f:2,cec8a043c430069c:0,ced198f5e4deae4e:3,ced94fdc27f235a9:0,cee03b8ee02f9bc6:0,cee194ca8451e9ce:2,ceed385593f044a6:2,cef976859ec838e9:0,cefa0dd8c93c6849:0,cefadc63d076c35c:0,cefcc8e7ee1a6dd4:3,ceff22b3524ac7d3:0,cf056c0061e1515a:3,cf0c472a159dc31b:1,cf0c7cd6c66f8d8d:2,cf103c7c3ee23393:3,cf13b682f512cb4d:1,cf1d85f1f06a72fb:3,cf1f2d6aa33380b9:0,cf20bff4ca470a62:0,cf23280740cf9f49:1,cf2b6c315b632778:2,cf3da01623aa331f:1,cf435b263f0dedf1:2,cf44099cf468d16d:3,cf46db5c5a2241a5:1,cf4dbc94ae8a32b6:3,cf4ddb9ba39cc80b:0,cf53c1b13d8819d5:0,cf5895acbc7a745d:2,cf5a656202d127ec:1,cf6615e30be6042e:2,cf66918cda30ab20:0,cf6e0f3ff2d4b145:1,cf75266d3c29f285:1,cf85034f6c6208dd:0,cf87bd01dda71d96:1,cf8f982cc0847784:1,cf9310987541e81c:1,cf95febfee837c6e:1,cf9f81f0fdec69ac:1,cfa1f25cfd5beb86:0,cfa4dff41fd4ab9f:3,cfa91a8eab84ea47:1,cfabcf8b4153cf36:1,cfad8e94af129f8c:3,cfb322fad20262d6:0,cfb75605f26a0fb6:3,cfb859cb27e63e11:0,cfc90d46b6ed3b9d:3,cfce1445e7ac0a9c:0,cfe44142eb7f16f3:0,cff0cea2dee1b473:2,cff291a51f938c0c:2,cffba82a301fcc37:1,cffeb10c25ed63e4:2,cfff333bc7a26da7:1,d0075b0b749dd472:3,d00d5408266656ca:1,d00da73c610e3f8d:2,d016a96a9825cb71:3,d01a2d354a277056:2,d022d9dc7be50b1a:0,d025ede59957de1a:1,d02ab793ea4383bc:1,d02c124b4cc2d818:0,d02e5e84a6d9abf5:0,d0372ab76fdd1ee7:1,d0378c450766248c:2,d03b339a038e98f4:1,d03b786a4015f793:1,d03c2bd54068fed9:0,d03f93db07e91417:3,d03fa3f5ae483b8d:0,d0438ea9b083f0d1:0,d044d03f59575299:0,d04dc7ef4a82b6e5:3,d0554e62083fb361:1,d05737dbe9aa2e64:2,d05d1d374dc37611:2,d067335537cad726:0,d06b89e9590b413e:0,d07031df0d0326d1:0,d0753fcb91673e83:1,d07cab2bba318eea:2,d07df56f79d3a21b:2,d07ef14f7c8ebcc7:3,d080e88add4ddede:1,d085dccc1943cc2e:2,d08cd8634f9a4537:0,d08fc0f5ebcb7e9f:1,d0914fbecd5aee60:0,d095eaebf8a9f50b:0,d0a1d05f362498a9:1,d0a5bb4cc8fcc86d:1,d0bd56b7a95bf6d2:1,d0c265ae43ffbb5a:0,d0c5d082c101926a:2,d0cbcb225be442ed:1,d0d608757f051067:1,d0db0e885d4c9ab2:1,d0de55c87fd36254:3,d0e105f8eb7c22dd:0,d0e41395f10c5c10:1,d0eda0f2e0ba90c0:0,d0ee659d75b07955:0,d0f0f0099ebfd099:0,d0f15ce0315b332b:1,d0fab67712d3622f:1,d0fb00b8cfebf671:3,d0fff89a7955b4a3:1,d114050e5d2a3d42:1,d1167afb0ead1d96:3,d118637dcbcd6308:2,d11b7e90ea3f3b78:1,d12bbf975933fd92:1,d12e21e4a261babc:0,d1313df78be6f64c:3,d135031ada4b2376:1,d137393e88a8988c:1,d13b129bb79ccfc6:0,d13c5445e7f1d0b2:0,d147e870628d75b9:1,d14943138607de9c:1,d149da38f7030265:1,d153d28ce612d760:0,d16b2e48c083b043:1,d17b4a424594bca3:2,d17d512bc642e345:3,d17e95c4368b2b50:3,d181017cb42b0196:1,d181d0d4e9d24ca6:1,d188b95aa606942a:1,d18c39908593037e:1,d18d0952aae03dbd:1,d18f0453e97e2e38:1,d1a5e6117117b6ff:2,d1a9aa19097e2cc4:0,d1ac01ef4961e9f4:2,d1ae30c8b6185d63:2,d1ae5dbdff2e580d:0,d1b8c95839dc9578:1,d1c399a1e6b22172:0,d1c702b022b130c1:0,d1d7798f1499916c:1,d1dc045fe9f476f3:0,d1df1da32b733350:1,d1e3859a07351e3f:1,d1e8dc4faf60050b:0,d1ee64f855e4349f:1,d1f080af76a4112e:1,d1f13fd70341640a:1,d1f5302ffe01a5a4:2,d1f9499bdcc43fff:1,d1fa55aa4a62177e:0,d204828931167172:2,d2088f6f9ed67b01:1,d20991e4de7bf188:2,d20dccc59272bd47:0,d21114a193fa946e:2,d213101b4710d763:1,d21462bddbb5c26e:0,d220899e50ba82e5:0,d22e63ee77b1bbdb:0,d2309ea4c5e8707a:2,d23c5d75922faec2:0,d244c5fce6b14df0:2,d24c023d4a497aab:0,d25309e78b842554:2,d253e786e9123525:1,d25af6bf34b27fd1:2,d25cfe07ae038c23:0,d2627c2f453a7d5d:1,d269dd6cfcd2cf16:2,d26eb8cc925e460e:0,d271009d54b2d4bb:1,d272e4771846e25f:1,d27b072ee8a49cec:2,d27f01a026bfc088:1,d285a40078fcaef6:0,d2868383851de657:0,d2868c592773a593:0,d2876fb1fab4e9cb:1,d28d5d675a84a0bf:2,d291ba89b1cfeb59:1,d291ddfc86b30b14:0,d292d684edc3d3e9:1,d292f73c9cd7dbd0:0,d294a4889f927a92:1,d2956420b56804aa:3,d296ce3a1678244b:3,d29d262d09706c84:3,d2a1d346bba119da:0,d2a62d192ad800ff:1,d2acb4ac59835e8a:1,d2b8b15e6e25d6f3:2,d2c6c837dfe216b2:1,d2cbee053f5b2e68:1,d2cd83ce95e4c8e5:1,d2d396771c7a1dcd:0,d2d8622b0ad0090f:0,d2e8a9796ed0a640:2,d2fcde0dd3a45833:0,d2fe986e94e26258:0,d301a7d44d379a32:3,d308c5046dd8f410:1,d3110ee52fe0fcdf:3,d316f2903aeb7e42:3,d317745ca18df376:1,d319bf2fb0f4da25:0,d3218fb8e8c60e88:1,d328c6d86ada2db2:2,d32955df1b0b9697:0,d3347cf64f7d5845:1,d3387c860596edde:1,d338c0a715eae326:1,d33c9938fa1d46b0:3,d34a6681688bdd77:2,d34f4066c0a660fb:2,d358996ed89e94dd:1,d35badd19332c0c3:3,d35d7831c84a3985:3,d35f6566e7c11237:1,d36006587731a8d2:3,d366e6733ff3f75a:0,d367cbb6e1387cd2:0,d3695109b9b97a26:0,d3730216fd2c1a51:2,d37639b05143ba13:0,d3803282e7b5430b:1,d388d3dd3572a93e:2,d38f946400e9b3bc:1,d38f9935438ea497:1,d392cc43b2232319:1,d39fb3e0437d1390:1,d3b246e5c8675678:1,d3c87380aea322d0:2,d3db592d2fdd8655:3,d3df63aa82b7b8c9:3,d3e5356b1a42d32a:2,d3f56373bcf0594c:1,d3f8d18b85102bc9:1,d3fb35fd27d8911b:1,d3ff7fc5d62cf246:3,d3ff9d6d76bf9d59:1,d4041d99315eb319:1,d40c442b91672160:2,d4178c00c6220f6c:1,d4198a1514c60d07:0,d41fa963f1a3986d:0,d42ddf18a44cf795:3,d43319a23ec547bd:0,d43d1c5cb8369221:3,d43dda68d6f791a6:3,d44077759d529f48:1,d4412c9dd63f558d:0,d442847c9fc8b43d:3,d4441e067ec615d1:1,d44b40870bfc5520:0,d44d964a0160b0f1:0,d455784534df3cec:3,d4647c89cbbf0cad:3,d4660dfc54064883:1,d469e257190b07f4:1,d46b1eac8e23afd8:3,d47036f683380f6b:1,d4751f6b92036d4f:0,d4afe8c6161c5eb1:3,d4aff747da56645c:1,d4b134b3f1edafcf:3,d4b2d9b6fbbbfbac:0,d4d06f3092f96cad:3,d4d8ebe444f8fa73:0,d4e56657c20aa7dc:1,d4e5ff58143d74fb:1,d4f294cf0367e91f:2,d4f62180b0fafcd5:3,d4fb36501451de06:0,d501e48abcdf8500:0,d5062f485c76bcc5:2,d507d874f42b29b2:1,d50a3cfbcbbc7e0f:2,d50bc7426f7304d7:0,d513f3e6621a4d3a:0,d514aaa2683759f5:0,d52212b4e38d57fb:0,d524fb3f89129f86:1,d5253812963b434e:1,d52bf91e046ceb4b:3,d52c0791572235f9:1,d532142e241a7341:0,d539d2a26b7d0a61:2,d53ff084daa64344:0,d5434f3ea8697d5e:3,d544473beea6f0a9:1,d554796c4ecd163b:2,d555c4cb6633ea6a:1,d55ccc8786b32a88:1,d569f6a6e6924cfa:3,d56ef3e6bf3bd6f5:2,d56fa901b2ddd2dd:3,d572f85364a4b5e1:0,d57fda08d43242e0:0,d588769e21a126c1:0,d58fa6732568b180:1,d594298b3e2fbfe7:3,d594cba05de62a73:0,d59674ce38182e4d:3,d5a7bc7228edcfdd:2,d5b5157741811fb7:1,d5bc9fe465330752:0,d5c1a03dd298c2d1:1,d5c85c90abf56ae1:1,d5cc22d7a9661179:1,d5cfe1da721e7111:2,d5d0f3122ffafb03:0,d5d4134a5747795d:1,d5d9008e4e320e41:0,d5df6f05609b6d3e:2,d5f78498dadc6d43:0,d5fe959ed8b29f47:2,d5ff84ce618604a9:1,d6006953b7f257aa:1,d603fee43640ed4b:2,d60b4f5fa6d45459:1,d60d843817015b8c:1,d61392bd5fbd8775:1,d6223d5e4b476d7f:1,d6229a22ed239601:2,d62435397481b9a2:1,d634fffffd3e528c:0,d6394f7561080284:0,d64303f45afe9efa:2,d6435e031150851e:3,d649d21a16c032d9:1,d64f14110aed6cdd:2,d64f5d8379795015:1,d64fc5e28b91d514:2,d65517e4393ed2c3:2,d65bb8ac3db23bd5:1,d666743df8f2ef1e:3,d678d46443386b95:2,d679ecb76eda707e:0,d6837bee5899ebfe:0,d68671219af8d27c:0,d68beb2467c59ff3:1,d68def65320ed393:1,d6923925aaeba7dd:1,d69335eb64753b80:1,d69938d6567d8470:3,d6a35326ddaf356e:0,d6a7353a5d4f4fe8:2,d6a8313ba0936a58:2,d6abee94a7db6194:0,d6acd6dd216cc72a:2,d6b7890e64136c62:2,d6b7ef95dfe511ba:2,d6ba2a6a3f8428e6:2,d6bc5af22ebb9101:1,d6c51f7b729318bc:0,d6ce5cff04fc1678:3,d6d87de07a277b0b:1,d6da674ffda263dc:3,d6de8d65b645ebad:0,d6e402e3f9b0bdf3:2,d6fd3b573016c04e:0,d6ff33591a066725:2,d7031f821a6c2330:1,d711b317ad95077c:3,d71f51bc384c7a3c:1,d732ee35e41b77db:2,d74fb085fbdb7c60:1,d75246fde3dfb52a:1,d758cd7ca9bd20dc:2,d75ec8c6872cb116:3,d7606e4ebdd8e3d8:0,d760d2c24b3bb8a0:1,d76f218c5caae9d7:1,d77175a86336334a:1,d772895c64466e62:1,d7779bb94c13b6ea:2,d78d71b67e744738:3,d7928f91d74e0d28:0,d793ffca983cac40:2,d794c918ca1194eb:0,d79c21180baed208:2,d79c21504110dd24:1,d79c34bbc968ef2c:0,d7a1777888212bf8:2,d7a346bd46e9b016:0,d7a56c1a076ce14f:0,d7a6fd26e5878d55:1,d7aad1cbfdf94646:1,d7b139d82b418f37:1,d7b58020ff5c7918:3,d7be0e036088c3b7:0,d7c2967357617fc8:3,d7c6e8c3a9754b4e:3,d7cb45576f8e634f:1,d7cc2528bc9bc3b5:3,d7cf8f9c5fee30fd:1,d7d4bafc4e04fd88:1,d7df9c60e37a7471:1,d7e40bf7bacf153e:1,d7e7d756e6431a64:0,d7e7ef129db7cd74:1,d7edf2aaad7f36f8:0,d7ee9cbcb62cfc78:0,d7f16fcff9c74bbc:1,d7fb030fcc9c8f66:1,d7ffb1aea5db90ff:1,d805ec3747db126d:3,d807b8b49fda9a88:2,d81d6726f24e7c5b:2,d81e7c8b81d3c295:0,d81f33161fa97459:1,d8267721ecf2e4ff:3,d8270218c161ec29:1,d82ffb055b8bc0b1:1,d8309d6a03195dd3:2,d8314da6df92ed02:3,d8384e244391d33f:0,d83ca0f7365f3d83:1,d83e864464450b3d:2,d8485592162b3324:1,d84b1ae7ce929662:3,d84cd6e3a585b3b6:0,d8525fcd6346fa1c:1,d85a9bc0899d1bc6:0,d85fc5c8eebf0486:1,d85fd2e599b132ab:0,d8645e2b327ad384:2,d879c78f97f62e01:1,d87ec39d34f1b3f3:1,d88285247529f0ef:1,d8b7f14adfaf6c55:1,d8bef90c7c7d61f9:0,d8bf0a877389b86c:2,d8c05091de32b87f:3,d8c1ab257bef12da:1,d8c49d6c2f950524:3,d8c61052f40b495f:1,d8cc996ccecfe621:0,d8cce4f37910e0f2:0,d8d20cfd0c62ad5f:2,d8d27f5f5e05beb0:0,d8d5e342039f013f:1,d8d654dfbd7f7be5:2,d8d7a5340e086844:1,d8e59abec75bfcc2:0,d8edd1e33f015d67:0,d8f61f4fb28681cb:2,d8fdabd902a2bc6b:3,d901173b6ed09763:0,d902fdde92ae860e:0,d905ae2d5fe62fdb:1,d906d239f253f7f1:3,d91e7c3b7aca5b8d:1,d927b3767051e9a8:1,d928e159d6ffc230:2,d92d9e5e90bba97b:1,d930f8bd8dbdd5cb:1,d9316cc6ed33bf90:1,d93c82954bfa2411:1,d941e907f9b27d96:0,d943c05705cd02fb:0,d95a532a24cbc29a:0,d95b2a973f1e60f5:0,d95c279064bc1208:3,d9629b6527002b44:2,d96592f465e3847a:1,d972fa9a09a6a404:3,d975810b28d6bd04:0,d975d601db53ecfc:0,d9801febb1fcebd1:3,d9827a98763cfee5:2,d988c12f6f2fdc3a:1,d98a90c9ee1d3aaf:0,d98c5d3ac6b654e8:1,d990d43ab0d57f74:2,d990fd99069abc6c:2,d9933fee87e1eb73:1,d995e73011525af8:3,d9960dd014bab3d2:0,d99c94ba2c4cf594:0,d9ac343bb7d0b8de:2,d9af24f2b232ea21:3,d9b1e0080d48ae1c:1,d9bab87f2dfdb29a:1,d9bf07ac031d7d27:2,d9c83e890969ddfe:3,d9ca94a568bdb1cc:2,d9d097a6efb89f12:2,d9e32d512905adb6:1,d9eb86b4f137c40a:2,d9f5fbc08fc20d4d:2,d9ffa3cc6daa5687:0,da09693f24f55e00:3,da18a3f63be5f272:2,da23fb33b4f6f208:0,da2b3b520942ab29:0,da2d70ca8288a8db:3,da35ea5d6695a70d:3,da370f16bf5a4972:3,da41a2354275c890:2,da4628dd0268eb18:3,da485d846236ece7:2,da521e30696cc7af:0,da62144dc39e2bef:1,da67312625c7ef56:1,da6a4e1fdaa2b67a:1,da73f493d0d36e89:2,da75d25b78941099:0,da796b7d6b9f7190:2,da7ec7e69a6bc3a6:0,da8ec103e306ffd0:1,da9074de14159638:2,da913af40b08a583:2,da9275afd647fce8:2,da96a0ca5896f739:0,da9a86a3f5318922:3,da9c2c55b0472eda:3,daa1d97e3398496e:2,daa3e038a574dd15:0,daac633c2c33781b:3,daad305f8ed55236:1,dab2412860694ed8:1,dab29d79d54ba8b7:1,dab2e8e5d3b0a554:2,dac04b95aa658beb:0,dac705b5007afd0a:2,dacc7f73721c745a:1,dacd3f046e36f792:1,dacf52a749f744d9:3,dad12106af7eb28a:1,dad9e3c275d368e5:3,dade89ed533f2fba:3,dae688c5df2ce716:2,dae9fd24538f57eb:1,daf6a7c479fa4f9d:0,dafb01e74f543c60:3,db04c7e5aff17e1c:1,db05c26cc74aebec:1,db0ed411233235ab:0,db1488d68b0496e9:1,db198a2ed92a7e1b:1,db2109fda9e2efb1:0,db21a607bccc3012:2,db270684e2e681db:1,db34da56e4e913bf:1,db37e04ecfbd835d:1,db3bed2bdffb7f60:2,db3d5e65ff8c03d6:1,db453a5e516d0205:1,db4699022c563d44:1,db4a9beed578eee5:3,db4fcf232c17151f:2,db5e24560a2c1992:0,db641e2819952cb9:0,db6dc6f0903d23de:0,db6df27d246f2a44:0,db6fdc3991c8ad23:0,db71548a43c2c90e:3,db764feb6e90ce3e:0,db76b591cb50d572:2,db79cd2de686d63b:2,db7c6abae6115831:1,db8042300c8d0632:1,db8bb31b6e5e20ef:0,db8cc0265e2e8ca2:3,db8e676dbc108775:1,db8ecba707031f7c:3,db90f0cfdc682e57:0,db918e5d46e9c581:1,db96ddfda591ecd1:1,db9ab4e0328863bc:2,dba2f89b90998bc1:2,dba8daa182ac9705:1,dbafb3d98860f75a:2,dbb15c8572ab7002:0,dbb164550a80606c:1,dbbee86914bedf18:0,dbc04e3105d5e7cd:2,dbc849f153192cfa:3,dbcb6ca96553bdfd:1,dbcda7b0eb30a7be:0,dbd77d6dd5b00c60:0,dbdc5ab128ccb2cb:1,dbdd4e208870d462:2,dbe3ddf65cc5912d:0,dbf3109a0928e44e:3,dc094210c236749b:1,dc1691a60e33e733:1,dc1d9b183b69f911:1,dc226628695f7f02:0,dc278b567013e408:1,dc294b4b0faf4e28:3,dc2c4bf73159d207:3,dc2d25fabbe3a9cf:0,dc35a901afcca6c5:1,dc3604238888bd84:3,dc3941d69b2039fa:1,dc39e94f95f5aa76:2,dc3bc71db0ed31bc:1,dc3f97a3276b21dd:0,dc4a634fe710c24a:3,dc53d2b8d6b6d6fe:3,dc57bb83d06b6199:1,dc5e89854560918a:0,dc5fd38ca4cf93df:2,dc74fa3562005b49:3,dc879d256d855f88:1,dc8c1c9a87c06f9b:3,dc909afa61bb03cd:1,dc93e1340ac0463a:2,dc9643d061fd73ed:1,dc97005a11796502:3,dc9cacffc0d6868a:2,dc9cbd52deecef75:1,dc9e4a1ffa6488dd:2,dca5e7914fa7d8b7:0,dcaaadce1e9a56dd:2,dcafc52ae2e2eb2a:0,dcb34bd31520bf88:3,dcb687516d8a07d4:1,dcb780c34aa9c79e:0,dcb97fa8eca2face:0,dcca4c325d7cd4bb:1,dcd31c5d1ca76fef:2,dcd4183545c7d45c:1,dcd6cdf9ee0e85a1:1,dcda8557a383ec30:0,dcdd667d514037d0:1,dcde85f3b32a26a4:1,dcdf265ce131500b:2,dcdfcee5779c1c2f:0,dcec621e5ad400cb:1,dcee678987564020:1,dcf6ed0c20890aa9:0,dcfa2c7d98b444e1:1,dcfab6a06e703df5:0,dcfb5d58487d5c97:0,dd069b04d378d98a:3,dd0a0576fd099e61:1,dd191c6f03101864:2,dd1d7c9324dd1962:0,dd1dba48744d9c11:1,dd231db94e08f2ba:0,dd23986c09c2e30a:2,dd27d395f220984a:2,dd33d952591213d1:0,dd3508229b0e6545:2,dd39fc1067502cf1:0,dd3ca357a2918027:1,dd4789f9e9ff3909:0,dd5feddc84666ca1:1,dd66d8dba541c760:1,dd69f2ea7d5e8d50:1,dd6af142daa12916:2,dd6dbcfa337d5ff3:1,dd6eafb6428be270:2,dd76bba2f42882b9:0,dd826cc9cd765c8b:1,dd93f46070aafe4c:2,dda3bb4428cc2698:1,dda4bad68003c6b5:2,dda7d95f952142a0:1,dda8660938bbe5ee:1,ddabe1d68855c301:1,ddb2cb7857fa7eb8:3,ddbaf2da5b2e8665:1,ddc74e642b50918d:1,ddccbd40008e7ae5:0,ddd32fc65f8d75cc:1,ddd572baf4914ed5:0,ddd6b39dec49f54b:1,ddea019098641240:1,ddee7eb235e65b92:1,ddf4370ab5d1fce2:0,ddf66eb2e14e0ba1:2,de0d6d91d95c19df:2,de0e5c285272bc00:2,de19719359f38d04:3,de1a091e4521966e:1,de2f460d459755a7:1,de3292afe0f3057c:0,de36015d90e88ca4:1,de370714780c99e5:1,de377483d3007e32:1,de3b21ada771af09:0,de3faca61e5d8a74:1,de3ffd83cb24b767:0,de405259441b996b:2,de419f5957ec97be:1,de428162e3392424:3,de43f8b53ab6446c:0,de461e18bc87060f:2,de4c26c0b932163a:0,de4ccff484e91105:0,de4d1ab198426990:1,de4ea567cb882cd4:0,de5dde55cc54398c:0,de66ac44d448b43e:0,de6d4ae8477c279e:3,de7203e8ee0c411d:3,de7595a16956bd9a:1,de82d99a4952e9f9:1,de8a0f0791161efc:1,de8c9e6cee7a8971:1,de8f852d8cff6248:0,de99e73f2b4abeb7:1,de9fb5a4b4529eb5:0,dea156afb69e3789:3,dea79bc3f0d08bc2:2,deaa15786bbbbd60:2,deb687b99d456328:2,deb6d9111777c05c:0,deb917e1f20abdd6:1,dec178f6c13a7000:0,dec357f59c4ff4ae:1,dec3efd07631ce55:1,dec680789b5019ac:1,dec7436cdff5d92a:2,dec83f9fe70a5501:1,decf1602d6d1fdfa:1,ded46332ab4056e5:0,ded49dc84c7e75bf:1,ded83ce8be30972d:1,dee76a8e7ebfc234:0,def158b0e6d418db:2,def46d19a1d10d10:3,def955f2cbe38588:1,df0cf088c756968b:0,df121c1c2cd36ef3:1,df12f1dbbff4b07d:1,df13dfcffe6f0412:1,df13f32538bd8fd6:0,df1801b9046d942f:1,df1d1fe753758e0d:0,df1e7cb607a730b2:0,df1f60b0dd433727:2,df1f8503286b1eb8:0,df29733ca1cdd5ca:1,df29a1a62d23737f:1,df2a4fcf40d6eb90:0,df3717ed14fcb0bb:3,df3a33beb3cd8106:1,df3d5778c627c354:2,df3f913ab3a8960e:0,df4323d935bc1aab:3,df489d3769b9bccc:1,df4b416b00200130:3,df4db994a13beb3d:3,df4f2549195c51b1:0,df51b1f96b018830:0,df5963cbdee7bdc9:0,df5d762e115c7df6:0,df5ee509ca9de01d:3,df62a9e46fab49cf:1,df68e380b975d4a2:1,df7cd20f8aa5a9af:2,df917e4f29b0e55f:0,df91bd0553341965:0,df9890a9e5bc1131:1,df9a7cb15afae96f:1,df9ac7854484faf2:1,df9f6dc482dd9e76:1,dfa8af790c213533:2,dfb54201cce2f872:2,dfb6bfecc9108924:1,dfb9af71a9622c45:1,dfc72caf45543dde:0,dfd3283982fdbb6f:0,dfd5046c751344fc:0,dfd74bbcf00c0118:1,dfda6d86a0108391:1,dffae14e575172d0:3,dffd2119c489dbda:2,e0089f2029546289:3,e012335650525759:1,e01ab3c701e2aea8:1,e02852c5a6fa1e8f:3,e02e14e7204e90cc:3,e03677e0e3beb1fe:0,e03ae3b9176f4787:2,e03c43ca1eed440b:3,e03cd42076158491:3,e03ef52d60d3ae39:1,e059a708b7f7da80:0,e05fc9f6a0c320b2:0,e060f9c185d9519b:2,e0618030e33973b5:0,e083bc8f4875dd45:2,e094142af6beed73:2,e0ae5a284205b7f6:0,e0bbdae8a6e65f2e:1,e0c46de230e14e8a:3,e0c4ac0451bba690:0,e0ca8eb1e513074a:1,e0cbaa9fe853e973:1,e0ce123db186a76c:0,e0d0005dbdafeca3:0,e0d90860c7412243:0,e0eed4ed591af123:1,e0f3d570b2f3063a:0,e0f5794c77cbec8b:1,e1008ca93818ed29:1,e10510ec0672b9d6:3,e119d05175a64a12:0,e11d8cb711ceade0:2,e12aeddb736bcc60:0,e12c5a8e15af3f85:0,e12d232f54b50454:3,e147b703db2d388f:1,e14997a811ed9108:1,e15491f087c1ee1b:0,e1582006c3ba8244:1,e159e1b95ba697ae:1,e161a4eb6ebc065c:1,e1643e1cf80528c6:1,e1741f3a77415bce:1,e1760b9ceb4fac75:1,e17f4bacb0dcbd75:1,e18a3dbce0f03460:0,e18a533c76f2c685:3,e19b8dda8f58c047:3,e19c7bad173fca65:2,e19ca968403c626b:2,e1a084641d138aff:1,e1a2bbebca30c59b:3,e1a46cee48a6247c:1,e1a48baddd610ccc:0,e1aa26070296d2a1:2,e1aba666db166ff4:0,e1b0f422bacb177a:2,e1bb458ca2518a7d:1,e1c52efdd6f9dfe6:0,e1c5540306cc6a52:1,e1c730b4ed4173e4:1,e1cc00a2c10b84db:1,e1cfc86430b6d35a:2,e1d9455207b329f9:2,e1dc72a94f5d6387:1,e1ec2ef7a574a321:3,e1ec754489e6b09f:1,e1fec4617ba5c6ae:1,e20170455184146f:3,e20209921d6d1499:1,e20411cbd7b650be:1,e20d79dbe15568a2:0,e210336d130bc22f:0,e213f2917e91dd48:3,e228d554970d589e:0,e22e7dfab121e521:1,e2397b9315564672:2,e23dc92c8429349c:0,e241eb7f3e0bf2b4:3,e242be0b6352a754:1,e247d43c34118525:2,e24abc3fcda164ce:1,e24c6b01d33ac10e:1,e254ab95f9074b0f:1,e25e1e3bfaa92b5f:0,e260f93b9b756da7:2,e263084acd38e690:1,e26ea228038e902c:0,e26f1574ad7241c7:2,e271366b7e32fe2b:1,e274d739265f7eca:0,e27aa87b8a40ef4b:1,e27be782a06e3bca:3,e27f3a7223bef5f9:0,e28671e899ec641f:0,e289b7bdea61fbda:1,e29e002565fd1251:1,e2a0ce5e7a980e9e:0,e2a2ae603eea73f4:2,e2a63c0609f4c3b2:0,e2ad8d3fea47cc7e:0,e2b2dcb36758ea44:0,e2bb80c31e6de957:3,e2bc1a318cffbb65:3,e2caca0464886f72:2,e2ce09664ad4c256:0,e2cf8a53f1b9923c:0,e2da83918b823032:3,e2dca7afbb29549b:0,e2df8ab01a3e5d35:1,e2e305ade1a71dfe:2,e2e3dddbd0c4a898:2,e2e76cc924025b03:2,e2eb0fd32d27c0f1:0,e2f0522c2bd67c63:1,e2fc34ebeeba7046:3,e301dcf878007063:2,e30a050b8b241ff2:3,e30ad0a6f0f70232:0,e3138250d3129a2a:0,e319ce3c3e4f8363:1,e319e88b2b8aae17:3,e324850ffcc6de97:1,e337edfb47895668:0,e3382c27afca7ec5:0,e33c3a419025c0d3:0,e33c72914c578d63:1,e33dc1c71c2097a9:0,e3416c7bb3ad2d82:1,e34ffcece9236063:2,e352d90ce729b031:1,e3600339f9e69181:3,e36559fb8d98ab1b:1,e366821cd8b2ef54:0,e3679237247c9fad:2,e368da921728e10b:1,e36bc607d6c9610a:1,e3741f556854e545:0,e376c108c4d26246:0,e377d32ce2d53539:0,e378643bccc5c626:0,e378dbfa94a82790:3,e37c62fe9ddb3865:0,e382cd4d81b08b96:0,e38de5fa030c0cb2:3,e38f1cd1fe31b56e:0,e3958e3f3b735f7c:1,e39d832544a82ff0:1,e3b1178f11a42344:3,e3b2e26dc6dee159:2,e3b38c3d97760288:0,e3b536f830553b5d:3,e3b5afd33926d735:0,e3b7573e09dbd371:3,e3bd837e7bfa7830:1,e3bda080572e13f6:2,e3c05184f2edc9a1:2,e3c2b42dbf2f558c:3,e3c7f1115699156e:1,e3cb41e43585099c:1,e3d4ac731b8b8c0d:1,e3d65ab87206b38e:1,e3da49ba651d1c54:3,e3db4c46b8962f0b:0,e3e29cac3c07a385:0,e3e3438102c0bd01:1,e3e51e4bc86a3faa:2,e3e6673a572b4fac:0,e3e9b9b51b9eeadd:1,e3eb32e0273070a6:1,e3f28ea78139332e:3,e3f5efc2a7f65ebb:0,e3f8df7e85b6a449:1,e3fcb7b17bb91e6f:1,e400a901d5a3ef3e:0,e40dd607064c2e63:0,e41912dffe2498f3:1,e41bded339f52065:3,e422f6fbfe69b46e:3,e426196ee61c3ee3:2,e4316f4d3d625d86:0,e43e88e99cee7575:2,e458e36db97200e9:1,e459d037b64c16fb:0,e46422f8b43556be:1,e46a2a9cd496547a:2,e46f51eb03c742c9:1,e470830fdc9693bb:0,e4808dff9714438b:3,e480b7151bbe49c2:1,e493b9d68301a0d7:0,e4958e3ebbc5ab7e:0,e49842043b3fef92:0,e49a58091714fe5b:1,e49a6fa13946fef0:1,e49f19db014bb6ce:1,e4a0e9ada4675fdf:0,e4a1e52e78f81dcf:1,e4a6c4a93f26b366:2,e4a7f714bc9e8433:2,e4ac30232e48bb67:0,e4b0eec12abf3897:1,e4b43f599ca16e0a:1,e4bda2bd2c2491d5:3,e4c7e3de477391d7:0,e4c7ec345408a8a9:2,e4d1ad3dd976da72:1,e4dbbd0852a9eb1f:0,e4dda52b54d9d070:3,e4e70e0ecbb0af92:2,e4eae4e3570a3830:1,e4f2f77c73bd38fc:0,e4f6761a6c89f8a9:2,e4fe8dec899279d5:3,e504133f95e41e34:0,e515e22ac1854d91:2,e516171b3ef30b31:1,e51a31ec7db8d1ad:1,e52a50a65c81246a:2,e52abb44a03cd79c:2,e52bbad94df6d0f2:2,e5315973ddf6e3c9:0,e5340691d076307c:2,e53a622930d05be7:3,e53ae20250532cfd:0,e54118d26d2af886:1,e5411e88f7224d99:1,e54319f41b7e5dd3:3,e5467b33dc88b0e3:1,e549d5544879445f:0,e54d20133bd50586:0,e550b478cb56d39b:2,e551234203aa771c:0,e55132b2e4d61b50:1,e557914ca2a126ce:1,e56729d2565c40f3:2,e568402caa9cad08:0,e57961c0deec9f5b:2,e57ae59439d7963b:0,e57f7225b1d3b218:0,e583d828367849bf:1,e58e3d4ee3863407:2,e590504347fd7b76:0,e5928c2343cfb773:0,e59d525697f4defb:1,e5bae3a62ffb0d5b:3,e5bc1d9c13b09261:1,e5bd0c8576ed549a:1,e5c7abeb073c651c:0,e5ca31d19b14666e:2,e5ddbe755c8a48c6:0,e5e261a06f064229:0,e5e3daf1e0df7035:0,e5e602bc7e1fdc64:1,e5e915eee99a7a6a:1,e5f00c3e344c6be6:1,e5f110dc308e5adf:0,e5f3c717d4438314:3,e5f6e9f4b3262c95:1,e5f75e9c06a6a1ee:1,e5fc145bc733d6b1:2,e5fc1fbe6992f212:0,e6005921751a3916:2,e603b50c8d5ac7e9:3,e610a6cf7527ec25:0,e61197dd9b48c0ca:2,e6192fab7fb0bad8:1,e619884e638eec7e:3,e61e68480c052720:1,e61f693a29c7cda8:0,e626f2031e3e444b:0,e6270350df84e17e:1,e63b0155eab118c6:1,e63c5f7dd9abf7aa:2,e641be9840d6e55f:1,e6429c2e9d273255:1,e642cdcc0049acbe:0,e64a2df0d377c3f1:2,e64e790b5bda247c:1,e6506791ffb39ad6:2,e652d5fe10e181a9:1,e6569c8b5fc0177d:2,e6580e3ea894c617:3,e659795b5136e91e:2,e65d35e0e637d287:0,e674b8d545a2c03a:0,e677e89c5f3cdd88:1,e680975ca02df7c9:1,e681a193042a9309:1,e687f1bc70e50aa5:1,e6895ec0ba4b1c36:1,e68be2c3495338e9:1,e68ec6b0d455aac4:1,e68f1961b1d8dbaa:2,e69adb5f5dd6a925:0,e69cb315cd4db05d:0,e6a7c5f91cfc967c:1,e6b1a9d5515346cf:0,e6b240198c5d670f:3,e6b4f080348c6783:0,e6b81c871eb3bcc8:1,e6ba51f76f69a0e2:1,e6badcab26e12beb:2,e6c34ec42e7c8588:1,e6cc16b6bfcd868b:0,e6d4061c266d9c27:3,e6d8c2c810efe860:1,e6ef79f57851defa:2,e6f4b5acc0bfaac9:0,e6fab150ee3a469b:1,e6fb1c3b9ddbadbb:1,e6fe4d4f38e1a892:0,e705d190936f30d5:1,e70b43dbc0ea71c9:1,e70f71bcf763768f:2,e70fde2733ae8437:0,e71a27e5fa595306:3,e71cf27e5dd889f1:1,e723bd971e8408ea:0,e7259af25ac14307:1,e72ac314a5000088:1,e7309afb36d82f4a:2,e7357dde07f88473:1,e7414d408ae6b01d:1,e749ed2ba265bcce:1,e7532ffcc5876eb0:2,e7661db00c87031b:1,e76a712773489ffb:0,e76af0e6310a332c:0,e76ba85c4467451d:2,e76e7793cc6a4693:0,e7737a749b61c9c5:3,e77565a03a9ffb63:0,e776736d42a7c803:0,e777a85478b6e2b1:0,e77d53cb63203a4b:2,e782af1b7f07cb12:0,e7879f4acb1cf995:2,e7894beebc8e376a:1,e79b47e3425ae3c3:0,e7a1949b8341613d:2,e7a75d5b44ffb64b:1,e7a84b41ccf7cebc:2,e7b96d846355de6c:0,e7b9a84e6e3cf71a:1,e7ba58686d5b2a60:0,e7bf9dc1b458ed78:2,e7c287a4da041ee3:0,e7c3e2d59f9a7016:1,e7c9093d28977324:1,e7d20537335a4c8b:0,e7dcdc61df713a51:2,e7e106037daf2def:3,e7e553c23551ab3c:2,e7eec30f8afbc7e0:1,e7ef4323da3183e4:1,e7efc68a781cf277:1,e7f719ea29349d7d:1,e7ff866cb8acc8e8:3,e807159da6f39d04:2,e80805037f479406:2,e8170bf39ae264fb:0,e81877a5751a8c00:3,e8213af420e27c46:3,e8232fe96e60bbd6:1,e824994bc6ba986b:1,e8274d4734c6a4b2:3,e82ee58c145a414e:1,e8328cdcc2a453e0:0,e832f22366d21f32:1,e83dc12ddc48b1ff:1,e843661d9ffed1f7:3,e84e850057367dad:1,e8506747be610f3d:1,e85ac6ee8dd9e864:3,e85c49991650b408:0,e85d334b8f607ea9:2,e862cec39405ac30:1,e874da2a511332f8:0,e879948c32c1e1ea:0,e87b3cf5891684bd:0,e88e1f2f95c8af26:1,e88fb19c27e25297:2,e88fbf6622ab3bc1:0,e8917b95980cfa22:0,e896acb79d790c20:0,e896ccc6f0e3b21a:1,e89eef9f4f3e0341:2,e8a27ee267075acd:1,e8a666773876e0b9:3,e8ac37300297bccf:2,e8b9081c1c2b46f5:1,e8c40bceaa95004d:2,e8c4e87ed376f17e:1,e8d81a3bfaeb58df:2,e8da0b31a744ba30:2,e8e5ca7a81c160d4:1,e8e8d9bf09db8224:3,e8f155671b79015b:0,e8f2242d8d7a3a89:1,e8fb90f866ee782e:2,e90267d9244b8354:2,e905560014baca07:0,e90ec254a8ffb2f7:3,e9105b0317dc8e56:3,e910f89b530a57e4:0,e919c995f7d0e9b8:2,e9276bf083141114:1,e92b7c5a6430284a:0,e93a2c4237650de7:1,e9476e505b92ee47:1,e94d71a2c458bcd4:0,e952503357185e13:0,e95ac8832aa68de4:2,e9660e95f8ae76ad:0,e96b54194e941b00:0,e973f98beb541874:1,e9771f57f84b7b79:0,e97902ff76ba1370:3,e98153a0187ee957:2,e98686dbb2125a2a:3,e98754a6703a2169:2,e98c7e63f693c97d:2,e98d16936dbcf6f7:3,e98d374442f9ef07:1,e994a83337d282b3:0,e994f25c86c4c8f0:1,e9961d52a21d0336:1,e997b4b658c495e3:0,e998fd33ebea37ec:0,e99bc972413991e5:1,e9a0ed25e5ce1183:0,e9a2f0d1f12929c9:0,e9ab2622de767cd7:3,e9b651af8e9d3ae7:2,e9c193e9df943cb9:2,e9caadca0caefd51:0,e9cbab63e87b9664:1,e9cd5cb46cecfaa0:0,e9d7eed9c0b7e1e8:0,e9db3f19418977c6:2,e9db874d7c3bc321:2,e9dd224f6ce60dc2:1,e9e7b46427ce562c:3,e9eb2b6111e78064:1,e9ebc44e01bc349f:0,e9ef9221394e46d7:0,e9f27f3b28be88c3:2,e9fcdab668197587:1,e9fda564404919be:1,ea1987d3845a48c5:3,ea28cbe21e9a6236:3,ea2ae25d58b29096:3,ea34c45c72ac4b7d:1,ea37ad2ded1149ea:1,ea37ee6c621bfcc2:0,ea3c6ecc94aecb2a:1,ea4dfa681597a8db:1,ea614d1d7ebee69e:2,ea69ff51f1d0cbb2:0,ea6cceddc67a308e:0,ea6edfbaa6468ab4:3,ea6f0aa1f6495c7c:0,ea70c7c73ad91b0b:0,ea71f772471da5e0:1,ea74ed53d37306a0:1,ea7eca6c4edd1563:3,ea808517c24feefe:2,ea80a45242ca264e:1,ea8423b5d1b019de:2,ea912dc1faa32430:0,ea92416c76963e86:0,ea99639f09687947:1,ea9af374e196b594:2,eaa17f93487db4d7:0,eaa5df3b31677969:0,eaa8316a15dccd67:1,eaa8d4588f9f24a5:1,eaaa7f46e15b2cca:0,eab0f97dc6baeb93:1,eabb82ccf706f5c7:1,eabee2e53da362f4:1,eac98160483aff51:1,eace79116f1776c0:2,eae6a41f5a085fdc:0,eaeb99b4fe065645:0,eaec580adb70a22d:2,eaee69716225e437:2,eaef1401567c6f00:1,eafa816fc985590e:2,eafb6a14385709df:1,eb116c939663fb14:0,eb165aa8cde715e0:1,eb1d5212881e179e:3,eb2138c5fcfac50f:0,eb235527766c816d:1,eb28f05e7a51ac49:3,eb29c2c34314b257:2,eb3297cdc137f1d4:0,eb3bcde32d24e494:1,eb418b06949b35c9:1,eb44cfc33c0680d6:2,eb46cb5c57b1a02f:0,eb49e4f9a72c6b78:0,eb4ba02940131cc8:1,eb50c401a0175f32:3,eb5289a03e588e10:0,eb52e6bf9e7ec302:0,eb561131a6003e38:1,eb605cf8bf56e193:2,eb6408daaa49dc4b:1,eb679f772847baf0:1,eb70eb6bda28c3d4:0,eb725e662abea9ce:1,eb834b4e999c539b:1,eb85839fbc364819:3,eb85d2c5e8d53f76:1,eb899b2d763d8e22:0,eb89dfd20d8e9d32:0,eb99bcf0548ccdb5:2,eb99e187c0c6c2f4:3,eb9c76fc62feb68d:2,eba704413f29cadc:0,ebad67a0e03684e1:1,ebaf306f41d14b99:3,ebb2cd44912cb83b:2,ebbd32a6e3e38480:1,ebc07605f8074cda:1,ebcd036d636baf2d:2,ebd4e2c20446b032:1,ebdff7a4c37f9bc3:0,ebe9255d7e1075e9:2,ebe9430288fbb888:0,ebeec010ad9822f6:2,ebfdfea2545d10fa:1,ec03b9da818da7a7:0,ec0b4f36ef27cf1e:1,ec0e2ed02f1cc4b6:0,ec1c1c8cd7dbdce3:2,ec201ed97872b0de:0,ec20fbaa23941e6e:3,ec2e6156a53fd25d:2,ec2f0ad70037908d:0,ec340432cb484486:2,ec36a1de63413223:1,ec39aa64f2d62a28:3,ec3dbdfe744a5ce1:3,ec3f974286b9a430:2,ec3fc5bbe032b84c:1,ec428dd40054204f:0,ec42fb79ba137eec:3,ec430aedeaf8e9d1:3,ec47a2d317b2d7df:2,ec485c9b20ac3348:2,ec5172ecd75afebe:2,ec54768808e0452b:1,ec605fe71e3e14d1:2,ec63195f237f9224:1,ec656ed77c6369d8:0,ec6ad09962762dab:2,ec70fdd2d1964c95:3,ec71a8e1e4929259:1,ec7a9139335ea42a:1,ec899f4b08a96b5e:3,ec9528903c81496c:0,ecaaafaa5760ae25:3,ecbb1483c7db98f8:0,ecbb4ce29bdc47c0:0,ecbdd0e9f5c05f98:1,ecd1d9c88ce9421b:1,ecd91a789b102963:3,ece6d2a5255c69ec:2,ececd7051c514b46:2,ecee3bff1c62fb42:0,ecf045058f94f079:1,ecf23383c35fb1a7:2,ecf4c623913d2a62:2,ecf66524bfb4cce0:3,ecf7ce77298f8674:1,ed03536841f9e047:2,ed039cd2eaa3ab49:1,ed03a71b0a8ff4f2:3,ed1d72f6b66d2d2c:0,ed2246dbdba5eee2:1,ed22f1d2045a8ba8:0,ed2c6a0c95652aad:3,ed422e8489adebe6:2,ed47db09e63dd75d:3,ed4a76fc878a8cbe:1,ed536693cc192898:0,ed5ddfbf56a740e3:1,ed66e9e2450e13d3:3,ed6eb0dd3bd026d6:1,ed73f4225d40540d:1,ed78600f1a3e5588:1,ed78970bd3e51c03:1,ed79f80a6ffd808d:0,ed7e05c72b8842fc:3,ed871adce886ec2f:2,ed87bee86c339995:0,ed8d6989103d3499:2,ed8f9774d90cc1cc:3,ed930f046431d90e:1,ed97174efefaaefe:1,ed9ee239a0ac8bf9:1,eda00de74f84a6bc:1,eda372837e494d2a:3,edaccc9a79d51e99:0,edbd821c22592223:0,edbd96d714d3a9e0:2,edc725493f438b99:2,edcd05eaf3bee321:0,edcd641f106fc2fd:1,edd8a64c3740a0e9:3,eddb4f974ed45dc1:0,ede21c5bf0dcf07d:2,ede9ad62d6658304:0,edf12c3fdae0793b:2,edf4369545e28125:2,edfb787af9e82bd2:2,ee087420f806bc5e:0,ee0aeda66249706b:3,ee0aef57a758f6c6:1,ee0dd3a8fc9275f8:0,ee1022f0f52f7021:0,ee1fae28d8c8acef:1,ee201cffd89f722e:0,ee215c00e2973e90:0,ee255bbb84427167:3,ee2c2f1fdcbaee65:1,ee2f68e07eadace0:0,ee2fc333c31cba20:1,ee3249ab5e9d1436:3,ee363a6555fb2080:3,ee41f63a627dcb21:1,ee433c9f4c68765b:3,ee4788021a86b7cd:1,ee487a0626a23aaa:1,ee4f1c8c7d6491ea:1,ee52c6f2d8f4f815:3,ee6099d47e963f80:0,ee671a0286c6c0df:1,ee6adc8e1eb18107:1,ee6bbaa1f93a5071:3,ee72ae3122d8d734:1,ee7402471467204c:2,ee7cd8e57e2f0adb:1,ee94c3c2a83a774c:2,ee954dec25443d0f:3,eea6062248dca245:0,eeab892708a1de92:2,eeacd80ab8160655:1,eeb325bf2a4e8f22:1,eeb5c2aa0c8e258c:0,eeb5e2468e5b7156:1,eec105cce9ab8cc1:1,eec21a15e6b85a41:2,eec6f5f863eb7e04:0,eec816eaf19b38d9:1,eed131c9b883b785:0,eed2329b1615bc41:0,eed3cf8bac041fd2:1,eed979af93c533f5:1,eee49fe082a2a289:1,eee4ba89feb57e49:2,eef2d30517c5a2c0:1,eef4122ec19ab1a0:1,eefbaefaf7b9bfb9:1,ef08f54871db4e63:0,ef0f2ecb328b16f3:0,ef14f5f294ba43d0:1,ef155bfaeb217ed0:1,ef1efe3f334013e7:0,ef2f7171e40cbb8f:3,ef302407e619fbb6:0,ef35650cc50ab566:0,ef3c459d7e20878f:1,ef3cebf789da7b77:1,ef3cf7520e42954e:1,ef3de3aeccd7e80e:1,ef41b8ce9bf00faa:2,ef4321f37ce6970b:0,ef5c3e3ef707d6ff:1,ef5cd8a464791308:0,ef5f93b3b1c71564:2,ef6541befb8bd850:0,ef673f2ef084240b:3,ef684d59f4dda293:0,ef68572453d90132:0,ef699a7226826dd7:0,ef6db10ec1c0243a:1,ef79cb4b2a8a0454:3,ef90f2394ba2d55c:1,ef9991f008a1ce00:3,efa0dfb0f7e2f06c:1,efa1a381499d29cc:3,efa58cae404215db:1,efaab7e6e9b3c272:1,efadf4ced8608dac:1,efb3f69346cb72ba:1,efbb59f1a1a3115b:2,efbd741db224f8cd:2,efc0de8a27bd6464:3,efc19c5de0834f44:1,efc31aca08adef9e:1,efc76d6e18930fd9:1,efcb184f255098f8:1,efd04d340ba6c7fb:1,efd26c191fa2eab5:2,efda09ec4e251274:0,efda28b31e9dc08b:1,efdab37536705c56:1,efe12b67a62b1c45:2,efe53319d48bdb7b:3,effaaa5e15cbda70:1,effbd420a1b2901b:0,effdee4f7c85c0b9:3,f00090aa2a4d02e0:1,f001f0943fd58003:1,f0020c2028439260:3,f004e93dee071f90:1,f006c5cb3a142bdd:3,f006fe8fb39238d7:1,f0138df72de20af6:2,f01a00808f66a1b9:0,f01adc84c54b98ee:2,f033842f994af769:1,f034d669e2c5ebd6:0,f037777d92cdd5ad:2,f038de1b98258f78:2,f039e35d8ad3d4d9:1,f03ddda207f38aea:0,f0439c414313c3c8:1,f050d95b4b770432:3,f0565a81aa3b80cf:2,f05eb4098169afc9:0,f073afd092d0aab5:2,f079922edcced939:2,f07b955fc428b363:1,f085c3addd31a062:2,f0882d501245f6ed:0,f08891a360fc672b:1,f08d29d2406ad512:1,f09250cc7aee1cd8:1,f0a676fb1c9b44dd:3,f0aa346fd16dce0f:2,f0ac110fd012a1c5:0,f0ae544c538bd46f:2,f0b52fea75df4f1f:1,f0c88ef9ed8b05b8:3,f0cf510898ce25ba:3,f0cf54f668880ba8:3,f0d02c0782f7cdd8:1,f0d166d847190082:2,f0d20b0c8c452bd6:1,f0ebd82695ced28b:0,f0f268e622a7750c:0,f0f563e7f9f4bb1c:3,f0f6a61719f1743e:1,f0f78033e4db4476:3,f0f85ddac5134dee:3,f107b2a52d02a1dc:3,f10b6538ed2246a2:1,f10ef19f13532342:1,f10f086dc08014ba:1,f11d22567af12aaa:1,f12c9d822cffa07b:3,f137b02e9e8c64bd:1,f13ee9f4cf8a3111:1,f1435e3801b50e3d:3,f14b5323d7c8b5ab:2,f1527c5ba4005f39:0,f155614f48ba24a0:2,f156c179e172bdfc:2,f15767092c433518:1,f158cde434cf3777:1,f166ede05252ea6e:2,f1689e0cac7eb4da:1,f185f530a543e915:0,f1931ad46cdc1f7c:1,f1a1bc47bc4315e5:1,f1a57bb46a7f641e:0,f1c035cd209e7f14:1,f1c09dc129a9f92e:0,f1c1815b62ca6c31:1,f1c1e642603fd78b:0,f1c9781aea77bd83:1,f1c9cd1f99245736:0,f1d4ebad466e9d10:2,f1d9f0727de688fe:0,f1dd3a204b67b78d:2,f1f024aeaabe83ec:0,f1fc89e6d8084801:0,f203c4b5e38ff336:2,f2108096ffed87ae:0,f211dbd74972e4de:2,f224005b9feb168c:2,f2308f107d8cca74:1,f233b87d99f174c1:2,f234f9c3a3b08dd4:2,f242076bb300e99e:0,f2455e8eb5c7c1ec:2,f245ae8a58e51f52:1,f2497a8c1897a25c:0,f250420635ad079d:1,f25327042d7340a7:1,f2534d30e5cd8a39:1,f258653c71e42160:1,f2657461a6c087bb:1,f2689385491510e4:1,f26e13aa299f9f63:0,f27636723dbd6d63:0,f278ce16be19ec58:0,f27f4c38083fd3b7:0,f27ff76c3b34cbb3:1,f28096b8e0cabf0b:3,f2820b45d2d6f5b8:1,f2820d8ca4cdc4b7:1,f28380fb10f6e1eb:1,f287b859da88ad41:2,f289d40239af5c49:3,f28dcc0c1b34b854:0,f29260279a51d083:1,f2a04261c1c93a74:0,f2accd78a70f79c7:0,f2b44e38dda27a15:2,f2b9e533eca0f211:3,f2c378be507109f5:2,f2d466a8957f4531:3,f2d8230569427f40:2,f2db91263bfb58d6:3,f2e1dd328ae4e10a:1,f2ecfadf25c2bdbf:3,f2ee82d58c99804f:0,f2eedad8a73b1980:0,f2f58771d194236b:1,f2fc588bffd3b78e:1,f3088f761cc878cb:1,f30c50f2eb8a75c2:1,f31342fbd0176712:1,f31b4463209f12b9:0,f31e25c7cfbddc46:1,f3236484ce123e83:3,f32f48eab0cb91b1:1,f3379acd32a16a5f:0,f34ab4145d05c6cc:0,f356b1d25e39782c:0,f35ee7933e9ae47c:2,f363e78df7d88d57:1,f36436d338e51e58:0,f36ea5d050c8b807:2,f3748730105aac8a:0,f377a72baf83d2bf:1,f37ac7e9b48b0adf:2,f3823e8442052478:1,f3842ed6547e4445:1,f391d17b109942ee:2,f39c738c44753190:2,f3a94159c9a5da14:3,f3ac48848056644b:3,f3b35dc4dd0d742f:1,f3bebf7d57549a7c:3,f3bed8c0d8dfba0a:2,f3bfa868a6fdef5e:2,f3cea8c82ffc2b88:2,f3d8b78929b7676b:1,f3e6f8c4bdb2d0ae:1,f3e8243b082bf0f6:0,f3e87345de72b162:1,f3f09b102ead0dfa:1,f3f1842ff8c43c9e:0,f3f249bbed789d8a:2,f3f5c1fc8ecb9ba8:0,f3f69477e0ce3a16:2,f3fb896654fff318:1,f4012bd0a907b561:3,f408fd3f6765daa0:1,f4093de660330985:0,f40e9d52a04e719b:1,f41032990b7e7d30:0,f4179bc6e313d4b5:0,f41b77c81d314014:2,f41decac4dd7fc7a:2,f41fc2610c3ba2c5:1,f423a3ea54dadbdd:1,f430517902b345e8:2,f43b77b6e2934ab3:1,f445422114093554:2,f4456587b62eb0d6:2,f445a9e885f51dd7:3,f44adf7a945031d8:1,f44bac54a684d32f:0,f4535da2f19f690a:1,f4564e905e709d1a:3,f45d357b53029eae:1,f460fb9b068b7ad2:2,f46387a9e7683ef6:0,f46917c956e69199:2,f477fd8115b165a6:2,f47a7194b49d3188:1,f47ec1bacf3b2247:1,f486c42d569899db:3,f4881023fc3a97a6:1,f48d1bf4fc09ebc2:1,f493777a0b7166d9:1,f49f68e997e7b733:1,f4a56df7128dfda9:0,f4a7aa371fcde90e:0,f4a8601115144c02:0,f4ab9b45911fcd4a:0,f4b01c36ecc2d16d:1,f4b26d420dd0dff8:1,f4bc612cc1131f0b:1,f4bea9773ddaf128:1,f4c1b898d8b98a28:1,f4c464f8018859a0:0,f4c649330cc88c74:1,f4cbd3cf7ef7858b:1,f4e1fb98dacc138c:3,f4e35be25f91b6c4:0,f4e414521d32a334:0,f4ee2d4310656509:1,f4f495a388123a83:1,f4f7a2f921db2e0d:2,f5015b78a963d036:1,f502f38f2612a1df:3,f502f83050e8ac63:1,f5051199205634eb:3,f50ba2c1823d925e:1,f51837ccf798f036:1,f51d727c37f16730:0,f521cc279c8ffcbf:0,f524117a565a2bcc:0,f52a4293a09a301b:2,f53296a75da25bc2:2,f5341b50674d177d:1,f5354cfc2966c877:1,f5364a40c4422847:0,f53b8f0f82db4b57:0,f53ea7ec656fd694:1,f54db8880161b0ba:1,f54f771104d87fcd:3,f5540b80c4cba7fa:0,f555e2ea0ebf87e4:0,f556870443e37853:1,f55929d5c638357c:2,f55d4cc93276375a:3,f568cfb0750050e2:2,f57176635d1b8c62:1,f5721d7c39ad1fc9:2,f5731d81080f67f7:1,f57395dab79d16cd:3,f57c051c3611e33d:0,f582841dc6f64e79:1,f5862c7781559dc5:2,f58b93a7fa4fea95:1,f59802b094dedf6d:2,f5a1b1c84d9cdaeb:2,f5aab9d69236d3b5:3,f5b22ad29c61b896:0,f5b33d093518dbc4:2,f5d198ecbccd411b:0,f5dca46b33c405b2:1,f5e7f6b68dc0067b:1,f5ed8b5c02896ca7:1,f5ee7c74641363d9:3,f5f1443fbb48809a:1,f5f400ec78216afb:1,f5f61af3208feaec:2,f6028b31636f562e:0,f60629381a391b79:2,f60c6f8b65305e7c:2,f610febe182ea9cb:1,f612e3c5db7d09c7:1,f615a95bd7c254cb:1,f61ec5d9eca989ac:2,f625f7c6dbcaf3b7:3,f6331af9f4072d30:1,f637155743e5d72f:0,f638034c52045db1:3,f63c3e82082def66:3,f6452c1ac7be447a:3,f65147e8dd572884:3,f66897628b0f25a0:3,f675d0347c48832c:0,f67907ed69f8411c:1,f6798033ab1aa34c:2,f67f71a427b2886d:1,f680f9525cd75d5e:0,f685301ff8ea2c50:0,f68652620b77c03d:2,f6866260f36281d1:0,f68aefecb0393d26:1,f68f3feed8b6e703:2,f6906da4a1dccf6a:0,f6af417cf2c13e3a:3,f6c1aa563f806c50:3,f6ccbdeea84aa2bf:1,f6cdfbc9e06e1371:0,f6d1cb1ff840820b:1,f6d36ec319596e51:3,f6d39b706dbddb94:3,f6d6ce346a651430:1,f6e111049116a52b:2,f6e22daba8684597:2,f6e2e21a7db4b679:0,f6f0c1a7320cf56e:2,f6f4292deacfa23a:2,f6fb9187fb848997:3,f70072a6708b8dfb:0,f700ddd9f76bfedf:0,f70296143f525728:1,f704dfea60df7b52:0,f706ef7c66f51d68:2,f7192955b94863d2:1,f7194cdaf4fecb37:1,f7222b9ab44442d9:2,f7255398588d00d2:3,f72613678c887880:3,f72636ddf5e63776:3,f7453363263de7bb:1,f746ed9f9b669f33:3,f74d0a8608542b6b:1,f74e1cc11b4288c9:0,f7534579f5faff69:0,f7554bdff15b5611:1,f75af7cc23026db8:1,f75ca4b26f0b4aec:3,f75db558613a3cec:1,f7675cd2c0a2c5e5:1,f76aed003348104b:0,f772a3553fd67a4a:0,f775e9a28deab1df:3,f791aff4179a51e8:1,f7984c0c6f518062:1,f79bff9baa19007b:1,f79d16b08ebea061:2,f7a228de0494797c:1,f7a3d6787d5398cc:0,f7a6b3a376a3ba53:1,f7a71d4dc445d5ec:0,f7a8c1878ed47f65:0,f7ac5a2d18e3aeb5:2,f7b1bca98bed4db9:1,f7b89d6147a8ebde:2,f7be43720c2f0cce:0,f7c196fa600be2aa:0,f7c340c93502e84c:0,f7c8a76b23483aa8:2,f7cb4609115c2f70:1,f7cc71f3b5943a57:1,f7d522bac16c4819:3,f7d8bf42e3e6f9a3:2,f7e62ce6479607b5:3,f7ed467ac010e72f:2,f7ef61b6cc7337eb:0,f7f2e582af6e9ffd:1,f7f6a66e0fa28a6f:1,f802062462c46ac9:2,f8065f58a3cd1095:0,f8088014ec4929f3:1,f80b02349c1c96cb:0,f80c1a12c6d4fb57:3,f80ca964179523ec:0,f8187b1dab7d167d:1,f81ad5db72bde606:0,f81b571098d072cf:1,f8278ec87fbf2e0e:0,f828e725b4d06268:1,f82a7a59f726d846:0,f82caa40e82e892a:3,f839edf5771fa74c:1,f83ae2b7bec24f56:2,f83c7e96ba55f318:2,f840c5af56e7fbc2:3,f84958187ccee1a7:2,f84972beb87d3676:1,f84a925e218eb484:1,f858a3e8b4a30127:1,f85ba42a58872f01:1,f85e9c9a591f71c6:1,f86280c3c4be25c5:0,f8661d0f91d25e70:0,f86ecf213b76c404:1,f870f0b01157922f:0,f8760f7e589199a9:0,f87ad665663878ba:2,f87cbd3861550ce3:0,f87e3ac033f28f71:3,f883ca6250377072:2,f884c2500438ac90:1,f8888435e293b615:1,f88d1e4b20d1f864:0,f8a4a7a4638a4eba:0,f8aca55f926e7fab:2,f8ad438d95366c3f:0,f8af75b2869bcb94:2,f8b7b2a6719220f4:1,f8ba42edb984c6d5:3,f8d7b5b25d9b8e28:1,f8dbd9b18efa3928:3,f8e27ebc39cc87da:2,f8f37a1eab20f465:1,f8f987f7fc93ac96:1,f8fbfcfe9e55b259:3,f8fd0f46702cceee:3,f8ff547bfd181ec8:0,f9004260da01607e:3,f90feef64203179a:3,f9101df0ec864c5e:1,f912bfaa4482f9f6:3,f919e2ab34138923:1,f91fd8338b38ede8:0,f920aebce3dbd1bf:1,f929a717884a1487:1,f92b7ca13d0c1176:0,f92cc4ec993044ef:1,f936b04aeade0704:1,f9383d83934c8528:0,f940d1db5af0613a:0,f942f57d508449cd:2,f94330bf2e6ff638:0,f9440a6cb50e2abe:1,f9479a664624257d:1,f9496b6a93f69b44:1,f94eafdf8a54eed9:0,f951fdab244aec8f:0,f95408d4730e682c:0,f959deb538437dfe:0,f95e4bb926ad5520:1,f95f28dc63d20af1:1,f96b1398bfe16b91:1,f9723656b6553f03:3,f976674f9530decf:2,f977070b688be976:3,f97abeca0e656b82:1,f97c55ab44afcfbf:3,f9840cfef22f4afe:3,f987bec29428573a:3,f98a190668a667f2:1,f98c06d635f1f748:1,f98c25df68df3dcb:0,f98f2f0f924a1734:2,f990d9ad0bc8225f:1,f9966c7f5064e3c9:1,f99a8d5cfe042856:0,f99b5d6a1acddda7:2,f9bd349b8fb035f8:3,f9bd8258263373ac:3,f9bed8b73996fd9d:1,f9c04b68b5b1eb9c:1,f9d309d01ba76440:2,f9d959f8f2c4ca58:1,f9e6a5e61d8f7448:0,f9e847c948aae268:1,f9eed0b4ef783200:1,f9efae3d5aaff98f:0,f9fa62c521f8d738:0,f9fb4dc99e0d75ca:1,fa01026e0f862f31:0,fa02e28829ceab15:3,fa0b01e832d4f75a:2,fa0c940b2d9cf02f:1,fa0fe5a677e34c57:1,fa1227a1453330bf:3,fa1399e5c87420ce:1,fa158031cdf48400:1,fa1d13ed30affed7:3,fa268c84d8275ef0:1,fa29a3ad94910a76:0,fa2f47c3cd36d2ba:1,fa3537ff6de8b50c:2,fa389827b68ab1a6:1,fa41e5145b0de48a:3,fa4dab16f6bc5844:0,fa4e0c0ef57081d0:2,fa50c1c690397a9f:2,fa530ba771edb367:3,fa53d8fa612944a9:0,fa6028d9b06ce39b:3,fa620ce2afa4aaa8:1,fa6cea81b7c64e4c:1,fa6ffbf32a2d7b73:0,fa72f084ec6b667e:3,fa7338ecba533cce:1,fa73be3efb284468:1,fa7961ff9c86ffde:1,fa7b54d366fdfcca:2,fa84a4d636f3b93d:0,fa92ab08fe70b447:1,fa9744b73cb3787d:1,faa13962ea6ac157:1,faa1e89ddd8c847b:0,faa20e8876717813:2,faa2919cb43136a8:3,faa8840129b0f27d:0,faab2c307eb3f611:1,fab1e50c35ca96b7:0,fab1e6336496d247:3,fab30789ce2bc201:1,fab66bf39574083a:0,fab9231131a52086:0,fab9c184cad22c18:2,fabba6059a6fd20c:1,fac4839e3b864d80:1,fac4a31677ddad66:0,fad74bffc089d5a2:2,fad81b22a5d1a195:0,fadc0f310cccc883:3,fae45c61c4666e88:3,fae8b377533427e1:2,faee557fca0870d8:0,faef37596fc79d86:1,faefb50b1d1641d2:1,faeffa3685fef462:1,faf35ad2b90943da:1,faf37108b4dd273d:1,faf7db21089a576b:0,fb1081f7f43c9ba0:1,fb10c8be2952a728:1,fb26a22d6967fb25:3,fb274f6db3c3b119:3,fb278c04c5b20f1c:0,fb287df16a08a67f:0,fb29b73f6b491450:2,fb2db8f51520f0ba:1,fb2f0b47dc7385ed:1,fb34e8cd358781a2:2,fb3732551962a2a0:1,fb37f5631492d141:1,fb40da03b9867fd0:3,fb49eefd74ed20bb:0,fb4af2f999a065c9:2,fb4bddd2fe357bb6:1,fb52efad3492466e:0,fb55de138c539a8e:1,fb5878b056cbdfc2:0,fb5eb6fc51cfbc40:1,fb67a29347511d82:0,fb6bc69f89c9b1f1:1,fb76cfe5f3901f2b:0,fb7ca8b0946b9855:0,fb7cd14812feec11:1,fb81e7fd90d5cc4a:1,fb8749454dac0164:3,fb9204c01073a9eb:2,fb962b83384956e9:0,fb975ddb0bb60e98:1,fb9d5178003553cd:0,fb9f4bd3741ca598:2,fbbbfe9745870338:1,fbbe389ad56160fb:0,fbc9073870c0c432:1,fbd170ee1d45c7dc:2,fbd570c81aa5e0c7:3,fbd69a7cdf88dfb4:1,fbdd19b0c70e4731:1,fbde6363f8aea2c2:0,fbeced797ef254dc:1,fbf0b5fe8eb786ea:1,fbf0ef3a0a67de12:0,fbf638da6b2a5606:0,fbfc2beb0d76378a:1,fc028751223fa726:1,fc0b40ac5a356c75:0,fc0c6f1fe74d12d2:0,fc23659a98e86ffd:2,fc29473695769b02:0,fc299dc8f8a2d02b:2,fc2be50b3a7274d5:1,fc3533d2fe440409:1,fc36d2c370e05a35:1,fc38d600e368fd20:3,fc41390bc1980d33:2,fc43b8de122ceb73:1,fc469a6ff64fee99:3,fc4c878def83a0b3:3,fc515b67ae3fd0c2:2,fc58badc76891a2f:0,fc62136aa14aee50:1,fc748af37949ade6:2,fc7605567468a45c:2,fc7665ea575f094e:1,fc768e3503562c9d:3,fc7878d6e08e2e83:2,fc7999a37a89da40:0,fc8577a5543daca5:0,fc873f0dd92fe50f:2,fc9281f00020b279:0,fc97e095eb988a7e:0,fca7a487fedba386:3,fcacb26d0445783f:2,fcaf4d718da7dfa2:3,fcb487b2aeca9756:0,fcbf727c4daab982:3,fcd9dfd9fba9825f:0,fce00fe12537a723:3,fce453a1641f1a07:1,fce4618f4213ff4b:1,fce6b39a88f4ca6a:1,fcf0ff54780479d2:1,fd029e35711bfbb1:1,fd10a1103242a366:2,fd17f8738f408ef0:0,fd1940705ddf65c9:0,fd1ea1a39cdf0872:1,fd24eabc44f81960:1,fd2929a5e2135f44:1,fd3924bc189fd9ef:3,fd3dfe4db02f1d9b:2,fd46d25c773312c7:0,fd46dba54dbff5f8:2,fd47ebb2d5407ab9:1,fd4f86f016802758:2,fd50be54570f06de:2,fd61f460a87573f4:1,fd67c7e3a2e3fad1:2,fd69fd3f37d3deb1:0,fd6c236f78d7fd8d:1,fd73b05d1e853203:1,fd8533819e367081:0,fd86722279be54e5:1,fd922f2d67afe1cd:1,fd98318bddde4802:2,fd9bbb4d0e28065a:3,fda26b851dede3a8:3,fdaf4160923da627:1,fdb706d0372fc06c:0,fdd7ca1916df16e4:2,fdd7ed6bfb4e117b:0,fdd8f6fd902347d8:3,fde479dcf6918dc0:0,fdefcd3a18392619:3,fdf4908e8c440024:0,fdf696d79cedd767:0,fdf738de831e3e7d:0,fdfe69802d64b8b8:0,fe00361c02a7b28c:2,fe007396e71b780c:2,fe013d3e6821421f:1,fe079e7b7ed9135d:3,fe082308ffb2f793:3,fe0d2c482e752b37:2,fe0dcdeeb6902887:3,fe117d4063347eef:0,fe244af18a4cb637:0,fe26671096111f57:0,fe2bb1973b3d652d:1,fe33e6a88cd21c26:2,fe3b389d46ab234d:1,fe3b58c622bec66d:3,fe40ed6edc448836:1,fe46bc005e476a6d:3,fe48f2d6ebe6eed3:3,fe4ed703dcb0a325:1,fe505c74b5423e84:1,fe57f496776d1947:0,fe5b477728e64fcd:0,fe6ef78a6495545f:0,fe6fed9e6a7dfa07:0,fe7056545ad6401e:0,fe71c9d1f7c5c5d9:2,fe8bc4b5e7224a4a:2,fe8c05c2dacd992e:1,fe8e25bb64861ddc:1,fe98062d65280717:2,fe9feabd6cf74e9b:1,fea203205f3b4f5f:0,fea66277a2a58843:1,feaa72bf1f7d34e5:2,feb2cc168f6c1852:0,feb92960050a339b:1,feb9ba1b10895aea:1,febbccbaf1066177:1,fec8573d272b2d5f:1,fec98ffb052f04e1:2,fef3976e13dd5814:3,fef7988e1aa7a7d2:3,ff1bee3b23a807b4:1,ff1e7ce77b54ec5a:0,ff28e0d93ea9651d:1,ff3122fbe4c69e89:1,ff31bcc7c3962e5d:2,ff3a7ba2d4e552fc:2,ff3b60eb273559da:1,ff3bd25d4076f864:1,ff48de39ca997388:1,ff4bbb836444f6f9:0,ff5158897382ab13:0,ff56b67dc7cb2270:0,ff579c47865c9b3c:2,ff57dcbc56cadbde:3,ff5827a27f0cb18b:1,ff68cd8f9a16261b:0,ff6cf83f67c2d74b:0,ff6db0579558625e:0,ff71843dd7406d33:2,ff76511510d7953a:2,ff80d3c612f6b223:0,ff8272b3797ec685:2,ff830016a81dc517:2,ff8a4d109d436d16:2,ff92c3a6b50ea435:0,ff97d2207bc1edc3:1,ffa0433254f9a608:0,ffa4248d34933cda:1,ffaaf13129e99dd3:0,ffad5ad8f9a0aba4:3,ffb49d0031b5c653:3,ffba7d8344b58f82:1,ffc28b777f4adb06:0,ffc3949422a0840a:0,ffc43f7562607fa9:2,ffcb772fdc6f64cc:3,ffd021e5203d4ddd:0,ffd72c479fee791f:1,ffd85eb6108dc76b:2,ffda8671aa7797d9:1,ffdbd70741874e6f:1,ffe07d34286c711c:1,ffe57a1b890eb8b3:3,fffa7e55838a3024:0';
let GW_ANSWER_KEY = null;
function gwAnswerKey() {
  if (!GW_ANSWER_KEY) {
    GW_ANSWER_KEY = {};
    GW_ANSWER_KEY_PACKED.split(',').forEach(pair => { const i = pair.lastIndexOf(':'); if (i > 0) GW_ANSWER_KEY[pair.slice(0, i)] = Number(pair.slice(i + 1)); });
  }
  return GW_ANSWER_KEY;
}
function gwNormQ(s) { return String(s == null ? '' : s).trim().replace(/\s+/g, ' '); }
function gwQHash(q, opts) { return crypto.createHash('sha256').update(gwNormQ(q) + '\n' + (Array.isArray(opts) ? opts.map(gwNormQ).join('\n') : '')).digest('hex').slice(0, 16); }
function gwBankAns(q, opts) { const k = gwAnswerKey(); const h = gwQHash(q, opts); return Object.prototype.hasOwnProperty.call(k, h) ? k[h] : -1; }

// v3.9 BLOCK (jodi-wise): dono me se kisi ne dusre ko block kiya hai to
// ye jodi ek dusre ke liye chhupi rahegi — baaki sab ke liye normal.
function blockedEither(a, b) {
  if (!a || !b) return false;
  return (a.blockedUsers || []).indexOf(b.username) >= 0 || (b.blockedUsers || []).indexOf(a.username) >= 0;
}
function setUserBlock(me, other, blocked) {
  if (!Array.isArray(me.blockedUsers)) me.blockedUsers = [];
  const has = me.blockedUsers.indexOf(other.username) >= 0;
  if (blocked && !has) me.blockedUsers.push(other.username);
  if (!blocked && has) me.blockedUsers.splice(me.blockedUsers.indexOf(other.username), 1);
  if (blocked) {
    if (Array.isArray(me.following)) me.following = me.following.filter(n => n !== other.username);
    if (Array.isArray(me.followers)) me.followers = me.followers.filter(n => n !== other.username);
    if (Array.isArray(other.following)) other.following = other.following.filter(n => n !== me.username);
    if (Array.isArray(other.followers)) other.followers = other.followers.filter(n => n !== me.username);
  }
}
// Username badalne ka cascade: username pure db me key/reference ki tarah
// ghumta hai — user record, posts (username + legacy user + likedBy +
// comments ke username/user), stories (username/views/likes), messages
// (from/to), har user ke followers/following/acceptedChats/blockedUsers
// arrays + chatCleared ki keys, notifications (user/from), reports
// (by/postUser), owners list, signals (from/to), pending signup ki key.
// Ek hi jagah rakho taaki koi reference purane naam par na reh jaye.
function cascadeUsernameRename(oldUn, newUn) {
  if (!oldUn || !newUn || oldUn === newUn) return;
  const swap = (arr) => { if (Array.isArray(arr)) for (let i = 0; i < arr.length; i++) if (arr[i] === oldUn) arr[i] = newUn; };
  const rec = byName(oldUn);
  if (rec) rec.username = newUn;
  (db.users || []).forEach(u => {
    swap(u.followers); swap(u.following); swap(u.acceptedChats); swap(u.blockedUsers); swap(u.noteLikes);
    if (u.chatCleared && typeof u.chatCleared === 'object' && Object.prototype.hasOwnProperty.call(u.chatCleared, oldUn)) {
      u.chatCleared[newUn] = u.chatCleared[oldUn]; delete u.chatCleared[oldUn];
    }
  });
  (db.posts || []).forEach(post => {
    if (post.username === oldUn) post.username = newUn;
    if (post.user === oldUn) post.user = newUn;
    swap(post.likedBy);
    (post.comments || []).forEach(c => { if (c && c.username === oldUn) c.username = newUn; if (c && c.user === oldUn) c.user = newUn; });
  });
  (db.stories || []).forEach(st => { if (st.username === oldUn) st.username = newUn; swap(st.views); swap(st.likes); });
  (db.messages || []).forEach(m => {
    if (m.from === oldUn) m.from = newUn; if (m.to === oldUn) m.to = newUn;
    if (m.reactionBy === oldUn) m.reactionBy = newUn;
    if (m.reactions && typeof m.reactions === 'object' && Object.prototype.hasOwnProperty.call(m.reactions, oldUn)) {
      m.reactions[newUn] = m.reactions[oldUn]; delete m.reactions[oldUn];
    }
  });
  (db.notifications || []).forEach(n => { if (n.user === oldUn) n.user = newUn; if (n.from === oldUn) n.from = newUn; });
  (db.reports || []).forEach(r => { if (r.by === oldUn) r.by = newUn; if (r.postUser === oldUn) r.postUser = newUn; });
  swap(db.owners);
  (db.signals || []).forEach(sg => { if (sg.from === oldUn) sg.from = newUn; if (sg.to === oldUn) sg.to = newUn; });
  if (db.pending && db.pending[oldUn]) { db.pending[newUn] = db.pending[oldUn]; db.pending[newUn].username = newUn; delete db.pending[oldUn]; }
  // v3.7: leaderboard best + purane results bhi naye username par jayein
  if (db.testBest) Object.keys(db.testBest).forEach(t => {
    const m = db.testBest[t];
    if (m && m[oldUn]) { m[newUn] = m[oldUn]; delete m[oldUn]; }
  });
  (db.testResults || []).forEach(r => { if (r && r.username === oldUn) r.username = newUn; });
  // v4.3.2: challenge, live results aur session tokens bhi naye naam par
  (db.challenges || []).forEach(c => {
    if (!c) return;
    if (c.creator && c.creator.username === oldUn) c.creator.username = newUn;
    if (c.opponent && c.opponent.username === oldUn) c.opponent.username = newUn;
    ['results', 'progress'].forEach(k => { const m = c[k]; if (m && Object.prototype.hasOwnProperty.call(m, oldUn)) { m[newUn] = m[oldUn]; delete m[oldUn]; } });
  });
  if (db.liveResults) Object.keys(db.liveResults).forEach(tid => { const m = db.liveResults[tid]; if (m && Object.prototype.hasOwnProperty.call(m, oldUn)) { m[newUn] = m[oldUn]; delete m[oldUn]; } });
  if (db.userTokens) Object.keys(db.userTokens).forEach(k => { if (db.userTokens[k] && db.userTokens[k].u === oldUn) db.userTokens[k].u = newUn; });
}
// Admin ke liye rich user record. passwordHash KABHI nahi jata, aur E2EE
// publicKey ki value bhi nahi — sirf hasKey boolean (key set hai ya nahi).
function adminUser(u) {
  return { username: u.username, name: u.name, bio: u.bio || '', avatar: u.avatar,
    phone: u.phone || '',
    email: u.email || '', emailVerified: !!u.emailVerified,
    verified: !!u.verified, blocked: !!u.blocked, ownerPower: isOwnerUser(u),
    testTickUntil: typeof u.testTickUntil === 'number' ? u.testTickUntil : 0,
    permanentTick: !!u.permanentTick,
    followers: (u.followers || []).length, following: (u.following || []).length,
    followerList: u.followers || [], followingList: u.following || [],
    postCount: db.posts.filter(x => x.username === u.username).length,
    messageCount: db.messages.filter(x => x.from === u.username).length,
    createdAt: u.createdAt || null, lastLoginAt: u.lastLoginAt || null,
    hasKey: !!u.publicKey };
}

function send(res, code, obj) {
  let body = JSON.stringify(obj);
  const headers = { 'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, x-admin-key, x-admin-token, x-user-token',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' };
  // Bade jawab (posts/users) gzip me — slow net par stream katne se bachav.
  if (body.length > 4096 && res._ae && String(res._ae).indexOf('gzip') >= 0) {
    try { body = zlib.gzipSync(body); headers['Content-Encoding'] = 'gzip'; headers['Vary'] = 'Accept-Encoding'; } catch (e) { body = JSON.stringify(obj); }
  }
  headers['Content-Length'] = Buffer.byteLength(body);
  res.writeHead(code, headers);
  res.end(body);
}
function readBody(req) {
  return new Promise(resolve => {
    let d = ''; let tooBig = false;
    req.on('data', c => { if (tooBig) return; d += c; if (d.length > 9e6) { tooBig = true; d = ''; } }); // v4.2: PDF upload (base64) ke liye bada cap
    req.on('end', () => { if (tooBig) return resolve({ __tooBig: true }); try { resolve(JSON.parse(d || '{}')); } catch (e) { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

// ---------- Telegram storage + message mirror (FREE, optional) ----------
// Set env TELEGRAM_BOT_TOKEN (BotFather se milega) and TELEGRAM_CHAT_ID
// (ek private channel jisme bot admin ho). Token kabhi code me mat likho —
// sirf hosting ke environment/settings me dalo.
// Kaam: (1) post ki photo Telegram channel par store hoti hai, server par
// sirf uski file_id rehti hai (server storage bachta hai).
// (2) har chat message ki ek copy Telegram par backup hoti hai.
const https = require('https');
const TG_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TG_CHAT = process.env.TELEGRAM_CHAT_ID || '';
const TG_ON = !!(TG_TOKEN && TG_CHAT);
function tgCall(method, params) {
  return new Promise(resolve => {
    if (!TG_ON) return resolve(null);
    const data = JSON.stringify(params || {});
    const r = https.request({ host: 'api.telegram.org', path: '/bot' + TG_TOKEN + '/' + method,
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
      resp => { let d = ''; resp.on('data', c => d += c); resp.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { resolve(null); } }); });
    r.on('error', () => resolve(null));
    r.write(data); r.end();
  });
}
function tgUploadPhoto(buffer, caption) {
  // multipart upload of an image buffer via sendPhoto; resolves to Telegram file_id or null
  return new Promise(resolve => {
    if (!TG_ON) return resolve(null);
    const boundary = '----gw' + Date.now();
    const head = Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="chat_id"\r\n\r\n' + TG_CHAT +
      '\r\n--' + boundary + '\r\nContent-Disposition: form-data; name="caption"\r\n\r\n' + (caption || 'GramWasi post') +
      '\r\n--' + boundary + '\r\nContent-Disposition: form-data; name="photo"; filename="post.jpg"\r\nContent-Type: image/jpeg\r\n\r\n');
    const tail = Buffer.from('\r\n--' + boundary + '--\r\n');
    const payload = Buffer.concat([head, buffer, tail]);
    const r = https.request({ host: 'api.telegram.org', path: '/bot' + TG_TOKEN + '/sendPhoto',
      method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary, 'Content-Length': payload.length } },
      resp => { let d = ''; resp.on('data', c => d += c); resp.on('end', () => {
        try { const j = JSON.parse(d); const ph = j.result && j.result.photo; resolve(ph ? ph[ph.length - 1].file_id : null); }
        catch (e) { resolve(null); } }); });
    r.on('error', () => resolve(null));
    r.write(payload); r.end();
  });
}
function tgUploadVideo(buffer, caption) {
  // multipart upload of a video buffer via sendVideo; resolves to Telegram file_id or null
  return new Promise(resolve => {
    if (!TG_ON) return resolve(null);
    const boundary = '----gw' + Date.now();
    const head = Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="chat_id"\r\n\r\n' + TG_CHAT +
      '\r\n--' + boundary + '\r\nContent-Disposition: form-data; name="caption"\r\n\r\n' + (caption || 'GramWasi video') +
      '\r\n--' + boundary + '\r\nContent-Disposition: form-data; name="video"; filename="video.mp4"\r\nContent-Type: video/mp4\r\n\r\n');
    const tail = Buffer.from('\r\n--' + boundary + '--\r\n');
    const payload = Buffer.concat([head, buffer, tail]);
    const r = https.request({ host: 'api.telegram.org', path: '/bot' + TG_TOKEN + '/sendVideo',
      method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary, 'Content-Length': payload.length } },
      resp => { let d = ''; resp.on('data', c => d += c); resp.on('end', () => {
        try { const j = JSON.parse(d); const v = j.result && j.result.video; resolve(v ? v.file_id : null); }
        catch (e) { resolve(null); } }); });
    r.on('error', () => resolve(null));
    r.write(payload); r.end();
  });
}
function tgUploadVoice(buffer, caption, ext, mime) {
  ext = ext || 'webm'; mime = mime || 'audio/webm';
  // Voice note upload: pehle sendVoice (OGG), fail ho to sendDocument (webm bhi chalega).
  function up(method, field, filename, ctype, pick) {
    return new Promise(resolve => {
      if (!TG_ON) return resolve(null);
      const boundary = '----gw' + Date.now();
      const head = Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="chat_id"\r\n\r\n' + TG_CHAT +
        '\r\n--' + boundary + '\r\nContent-Disposition: form-data; name="caption"\r\n\r\n' + (caption || 'GramWasi voice') +
        '\r\n--' + boundary + '\r\nContent-Disposition: form-data; name="' + field + '"; filename="' + filename + '"\r\nContent-Type: ' + ctype + '\r\n\r\n');
      const tail = Buffer.from('\r\n--' + boundary + '--\r\n');
      const payload = Buffer.concat([head, buffer, tail]);
      const r = https.request({ host: 'api.telegram.org', path: '/bot' + TG_TOKEN + '/' + method,
        method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary, 'Content-Length': payload.length } },
        resp => { let d = ''; resp.on('data', c => d += c); resp.on('end', () => {
          try { const j = JSON.parse(d); resolve(pick(j) || null); } catch (e) { resolve(null); } }); });
      r.on('error', () => resolve(null));
      r.write(payload); r.end();
    });
  }
  const doc = () => up('sendDocument', 'document', 'voice.' + ext, mime, j => j.result && j.result.document && j.result.document.file_id);
  if (ext === 'ogg') return up('sendVoice', 'voice', 'voice.ogg', 'audio/ogg', j => j.result && j.result.voice && j.result.voice.file_id).then(id => id || doc());
  return doc();
}
// v4.2: PDF Folder — PDF ko Telegram document storage me rakho, DB me sirf file_id.
function tgUploadDocument(buffer, filename, caption) {
  return new Promise(resolve => {
    if (!TG_ON) return resolve(null);
    const boundary = '----gw' + Date.now();
    const head = Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="chat_id"\r\n\r\n' + TG_CHAT +
      '\r\n--' + boundary + '\r\nContent-Disposition: form-data; name="caption"\r\n\r\n' + (caption || 'GramWasi PDF') +
      '\r\n--' + boundary + '\r\nContent-Disposition: form-data; name="document"; filename="' + String(filename || 'file.pdf').replace(/"/g, '') + '"\r\nContent-Type: application/pdf\r\n\r\n');
    const tail = Buffer.from('\r\n--' + boundary + '--\r\n');
    const payload = Buffer.concat([head, buffer, tail]);
    const r = https.request({ host: 'api.telegram.org', path: '/bot' + TG_TOKEN + '/sendDocument',
      method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary, 'Content-Length': payload.length } },
      resp => { let d = ''; resp.on('data', c => d += c); resp.on('end', () => {
        try { const j = JSON.parse(d); resolve((j.result && j.result.document && j.result.document.file_id) || null); }
        catch (e) { resolve(null); } }); });
    r.on('error', () => resolve(null));
    r.write(payload); r.end();
  });
}
function tgDownloadFile(fileId) {
  return new Promise(resolve => {
    if (!TG_ON || !fileId) return resolve(null);
    tgCall('getFile', { file_id: fileId }).then(j => {
      const fp = j && j.result && j.result.file_path;
      if (!fp) return resolve(null);
      const r = https.request({ host: 'api.telegram.org', path: '/file/bot' + TG_TOKEN + '/' + fp, method: 'GET' },
        resp => { const chunks = []; resp.on('data', c => chunks.push(c)); resp.on('end', () => resolve(resp.statusCode === 200 ? Buffer.concat(chunks) : null)); });
      r.on('error', () => resolve(null));
      r.end();
    }).catch(() => resolve(null));
  });
}
async function tgStorePostImage(post) {
  if (!TG_ON || !post.image) return;
  try {
    if (post.image.startsWith('data:')) {
      const b64 = post.image.split(',')[1] || '';
      const buf = Buffer.from(b64, 'base64');
      if (buf.length > 0 && buf.length < 10 * 1024 * 1024) {
        const fid = await tgUploadPhoto(buf, '@' + post.username + ': ' + (post.caption || ''));
        if (fid) { post.telegramFileId = fid; post.image = ''; await saveDb(); }
      }
    } else if (post.image.startsWith('http')) {
      const j = await tgCall('sendPhoto', { chat_id: TG_CHAT, photo: post.image, caption: '@' + post.username + ': ' + (post.caption || '') });
      const ph = j && j.result && j.result.photo;
      if (ph) { post.telegramFileId = ph[ph.length - 1].file_id; await saveDb(); }
    }
  } catch (e) { /* Telegram fail ho to post server par hi rehta hai */ }
}
function tgMirrorMessage(m) {
  if (!TG_ON) return Promise.resolve(null);
  // Encrypted message (enc: se shuru) Telegram par bhi sirf cipher jata hai —
  // asli text na server ko milta hai, na Telegram ko. 🔒
  const bodyText = String(m.text || '').startsWith('enc:')
    ? '🔒 encrypted message (sirf bhejne wala aur paane wala hi padh sakta hai)'
    : (String(m.text || '').startsWith('ttt:') ? '🎮 Tic-Tac-Toe game ki chaal' : (String(m.text || '').startsWith('postshare:') ? '📸 Post share kiya' : (String(m.text || '').startsWith('profile:') ? '👤 Profile share kiya' : (String(m.text || '').startsWith('ytshare:') ? '🎬 Reel share kiya' : m.text))));
  return tgCall('sendMessage', { chat_id: TG_CHAT, text: '💬 @' + m.from + ' → @' + m.to + ': ' + bodyText }).catch(() => {});
}

async function handleRequest(req, res) {
  try { res._ae = (req.headers || {})['accept-encoding'] || ''; } catch (e) {}
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  if (req.method === 'OPTIONS') { send(res, 200, {}); return; }

  await ensureDb();
  ensureWallpaperSeeds();
  await refreshIfStale(p, req.method);

  // Serve admin panel at /admin if the file sits next to the server folder
  if (p === '/admin' || p === '/admin/') {
    const f = path.join(__dirname, '..', 'admin', 'index.html');
    if (fs.existsSync(f)) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(fs.readFileSync(f)); return;
    }
  }
  if (p === '/' || p === '/health') { send(res, 200, { app: 'GramWasi', ok: true, telegramStorage: TG_ON, storage: SUPABASE_ON ? 'supabase' : 'file' }); return; }
  if (p === '/api/avatar' && req.method === 'GET') {
    const un = String(url.searchParams.get('u') || '').toLowerCase();
    const usr = byName(un);
    const av = usr && usr.avatar;
    if (!av) { send(res, 404, { error: 'avatar nahi hai' }); return; }
    if (av.indexOf('data:') === 0) {
      const mm = av.match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
      if (!mm) { send(res, 404, { error: 'avatar kharab hai' }); return; }
      const buf = mm[2] ? Buffer.from(mm[3], 'base64') : Buffer.from(decodeURIComponent(mm[3]));
      // v= wali URL photo badalte hi badal jati hai — lambi cache safe hai.
      // Bina v wali purani URL par chhoti cache, taaki naya photo jaldi dikhe.
      const cc = url.searchParams.get('v') ? 'public, max-age=31536000, immutable' : 'public, max-age=60';
      res.writeHead(200, { 'Content-Type': mm[1] || 'image/jpeg', 'Content-Length': buf.length, 'Cache-Control': cc, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' });
      res.end(buf); return;
    }
    // Apni hi avatar URL save ho gayi ho (purana client bug) to redirect
    // loop rokne ke liye fallback photo do.
    if (av.indexOf('/api/avatar') >= 0) { res.writeHead(302, { Location: 'https://picsum.photos/seed/' + encodeURIComponent(un) + '/200/200' }); res.end(); return; }
    if (/^https:\/\//.test(av)) { res.writeHead(302, { Location: av }); res.end(); return; }
    send(res, 404, { error: 'avatar nahi hai' }); return;
  }
  if (p === '/api/media' && req.method === 'GET') {
    // Telegram par stored photo ko wapas dikhana: /api/media?postId=<id>
    const wantId = url.searchParams.get('postId');
    const msgId = url.searchParams.get('msgId');
    if (msgId) {
      // v4.3.2: chat media sirf signed URL se khulega (dusre ki chat ki
      // photo/voice guess karke nahi khulegi) aur Telegram file server se
      // proxy hogi — bot token kabhi bahar nahi jayega.
      if (!mediaSigOk('msg', msgId, url.searchParams.get('exp'), url.searchParams.get('sig'))) { send(res, 403, { error: 'media link expire ho gaya — chat dobara kholo' }); return; }
      const mm = (db.messages || []).find(x => String(x.id) === String(msgId));
      if (mm && mm.telegramFileId && TG_ON) {
        if (await proxyTgMedia(res, mm.telegramFileId)) return;
      }
      // Telegram upload fail hua tha to message me fallback data-URL pada hai —
      // wahi serve karo, warna voice/photo hamesha ke liye atak jata tha.
      const mdu = mm && (mm.imageData || mm.audioData);
      if (mdu) {
        const mt = mdu.match(/^data:([^;,]+)/);
        const mbuf = Buffer.from(mdu.split(',')[1] || '', 'base64');
        res.writeHead(200, { 'Content-Type': mt ? mt[1] : 'application/octet-stream', 'Content-Length': mbuf.length, 'Cache-Control': 'private, max-age=3600', 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' });
        res.end(mbuf); return;
      }
      send(res, 404, { error: 'media nahi mila' }); return;
    }
    const post = db.posts.find(x => String(x.id) === String(wantId)) || (db.stories || []).find(x => String(x.id) === String(wantId));
    if (!post) { send(res, 404, { error: 'post nahi mila' }); return; }
    // Stored image khud ek data-URL hai (Telegram copy nahi bani thi) —
    // bytes decode karke seedha serve karo. 302 redirect data: URL par
    // WebView me kaam nahi karta, aur v1.9 se list payload media ko yahi
    // se mangta hai, isliye ye rasta pakka chalna chahiye.
    if (post.image && post.image.indexOf('data:') === 0) {
      const mt = post.image.match(/^data:([^;,]+)/);
      const dbuf = Buffer.from(post.image.split(',')[1] || '', 'base64');
      if (dbuf.length) {
        res.writeHead(200, { 'Content-Type': mt ? mt[1] : 'application/octet-stream', 'Content-Length': dbuf.length, 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' });
        res.end(dbuf); return;
      }
    }
    if (post.telegramFileId && TG_ON) {
      if (await proxyTgMedia(res, post.telegramFileId)) return;
    }
    if (post.image && /^https:\/\//.test(post.image)) { res.writeHead(302, { Location: post.image }); res.end(); return; }
    send(res, 404, { error: 'media nahi mila' }); return;
  }
  if (p === '/api/telegram/discover' && req.method === 'GET') {
    // Bot ko channel me add karke channel me ek message bhejo, fir ye kholo —
    // chat id dikh jayegi jo TELEGRAM_CHAT_ID me dalni hai. (Admin only)
    if (!adminKeyOk(req) && !adminTokenValid(req.headers['x-admin-token'])) { send(res, 401, { error: 'admin key chahiye' }); return; }
    if (!TG_TOKEN) { send(res, 200, { telegramStorage: false, note: 'TELEGRAM_BOT_TOKEN set nahi hai' }); return; }
    const j = await new Promise(resolve => {
      const r = https.request({ host: 'api.telegram.org', path: '/bot' + TG_TOKEN + '/getUpdates', method: 'GET' },
        resp => { let d = ''; resp.on('data', c => d += c); resp.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { resolve(null); } }); });
      r.on('error', () => resolve(null)); r.end();
    });
    const chats = [];
    ((j && j.result) || []).forEach(u => {
      const c = (u.channel_post && u.channel_post.chat) || (u.message && u.message.chat);
      if (c && !chats.some(x => x.id === c.id)) chats.push({ id: c.id, title: c.title || c.username || c.first_name || '', type: c.type });
    });
    send(res, 200, { chats }); return;
  }

  const body = req.method === 'POST' ? await readBody(req) : {};
  if (body && body.__tooBig) { send(res, 413, { error: 'data bahut bada hai' }); return; }
  // Har POST handler se pehle DB fresh kar lo (upar refreshBeforeMutation
  // dekho) — mutation kabhi purane snapshot par nahi chalna chahiye.
  if (req.method === 'POST') await refreshBeforeMutation();
  const isAdmin = adminKeyOk(req) || adminTokenValid(req.headers['x-admin-token']);

  try {
    // ===== v4.0: ID banao (username + Gmail + password -> 4 ank code) =====
    if (p === '/api/auth/check' && req.method === 'GET') {
      if (!ipRate(res, req, 'auth-check', 60, 10 * 60 * 1000)) return;
      const un = String(url.searchParams.get('username') || '').toLowerCase().trim();
      const em = String(url.searchParams.get('email') || '').toLowerCase().trim();
      cleanPending();
      const usernameFree = un ? (!byName(un) && !(db.pending[un] && db.pending[un].email !== em)) : null;
      const emailFree = em ? !db.users.some(x => x.email === em) : null;
      return send(res, 200, { ok: true, usernameFree, emailFree });
    }
    if (p === '/api/signup' && req.method === 'POST') {
      if (!ipRate(res, req, 'signup', 10, 10 * 60 * 1000)) return;
      cleanPending();
      // PENDING signup: account abhi NAHI banta. Username+Gmail+password milte
      // hain, Gmail par 4 ank ka code jata hai (5 min valid, 3 galat par band).
      // Sahi code dalne par hi ID banti hai.
      const username = String(body.username || '').toLowerCase().trim();
      const email = String(body.email || '').toLowerCase().trim();
      if (!USERNAME_RE.test(username) || badKey(username)) return send(res, 400, { error: 'Username 3-20 akshar ka rakho, akshar se shuru karo (a-z, 0-9, _ .)' });
      if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return send(res, 400, { error: 'Sahi Gmail dalo.' });
      if (!body.password || String(body.password).length < 6) return send(res, 400, { error: 'Password kam se kam 6 akshar ka rakho.' });
      if (byName(username)) return send(res, 409, { error: 'Ye username pehle se hai, dusra chuno.' });
      db.pending = db.pending || {};
      const heldPend = db.pending[username];
      if (heldPend && heldPend.email !== email) return send(res, 409, { error: 'Ye username pehle se hai, dusra chuno.' });
      if (db.users.some(x => x.email === email)) return send(res, 409, { error: 'Ye Gmail pehle se hai, login karo.' });
      if (!MAIL_CONFIGURED) return send(res, 503, { error: 'Abhi code nahi bhej pa rahe, thodi der baad try karo.' });
      if (!emailOtpRateOk(email)) return send(res, 429, { error: 'Bahut baar code manga liya — thoda ruk kar try karo.' });
      const salt = crypto.randomBytes(16).toString('hex');
      db.pending[username] = { username, name: String(body.name || username).slice(0, 40), email,
        passwordSalt: salt, passwordHash: pwHashStrong(String(body.password), salt), codeAt: Date.now(), exp: Date.now() + 30 * 60 * 1000 };
      const code = makeEmailOtp(email);
      await saveDb();
      const sent = await sendOtpEmail(email, code);
      if (!sent) return send(res, 502, { error: 'Abhi code nahi bhej pa rahe, thodi der baad try karo.' });
      return send(res, 201, { needVerify: true, pending: true, mailSent: true });
    }
    if (p === '/api/resend-code' && req.method === 'POST') {
      if (!ipRate(res, req, 'resend', 10, 10 * 60 * 1000)) return;
      const username = String(body.username || '').toLowerCase().trim();
      cleanPending();
      const pend = db.pending[username];
      if (!pend) return send(res, 404, { error: 'Pending signup nahi mila, pehle ID banao.' });
      if (!MAIL_CONFIGURED) return send(res, 503, { error: 'Abhi code nahi bhej pa rahe, thodi der baad try karo.' });
      if (!emailOtpRateOk(pend.email)) return send(res, 429, { error: 'Bahut baar code manga liya — thoda ruk kar try karo.' });
      pend.codeAt = Date.now(); pend.exp = Date.now() + 30 * 60 * 1000;
      const code = makeEmailOtp(pend.email);
      await saveDb();
      const sent = await sendOtpEmail(pend.email, code);
      if (!sent) return send(res, 502, { error: 'Abhi code nahi bhej pa rahe, thodi der baad try karo.' });
      return send(res, 200, { needVerify: true, mailSent: true });
    }
    if (p === '/api/verify-email' && req.method === 'POST') {
      if (!ipRate(res, req, 'verify', 20, 10 * 60 * 1000)) return;
      // Sahi code = tab ID BANTI hai. Galat code par kuch nahi banta.
      const username = String(body.username || '').toLowerCase().trim();
      cleanPending();
      const pend = db.pending[username];
      const existing = byName(username);
      if (existing && existing.emailVerified) {
        return send(res, 409, { error: 'Ye username pehle se hai, dusra chuno.' });
      }
      if (!pend) return send(res, 404, { error: 'Pehle ID banao karke code lo.' });
      db.otpsEmail = db.otpsEmail || {};
      const vr = verifyOtpRec(db.otpsEmail, pend.email, String(body.code || '').trim(), emailOtpHash);
      if (!vr.ok) { await saveDb(); return send(res, 400, { error: vr.error }); }
      if (byName(username)) return send(res, 409, { error: 'Ye username pehle se hai, dusra chuno.' });
      if (db.users.some(x => x.email === pend.email)) return send(res, 409, { error: 'Ye Gmail pehle se hai, login karo.' });
      const u = { id: db.seq++, username, name: pend.name, bio: '', email: pend.email,
        emailVerified: true,
        avatar: initialAvatar(pend.name),
        passwordSalt: pend.passwordSalt, passwordHash: pend.passwordHash, verified: false, blocked: false,
        followers: [], following: [], acceptedChats: [], blockedUsers: [], chatCleared: {}, lastSeen: 0, note: '', noteAt: 0, createdAt: Date.now(), avatarVer: Date.now(), lastLoginAt: Date.now() };
      db.users.push(u);
      delete db.pending[username];
      const out = loginResponse(u); out.created = true;
      await saveDb();
      return send(res, 201, out);
    }
    if (p === '/api/login' && req.method === 'POST') {
      if (!ipRate(res, req, 'login', 20, 10 * 60 * 1000)) return;
      // v4.0: Gmail ya username — dono chalega. 5 galat password par 10 min lock.
      // v4.3.2: galat ID aur galat password par ek hi jawab (kaun si ID hai,
      // ye bahar wale ko pata nahi chalega) + nakli verify se time bhi ek jaisa.
      const idRaw = String(body.id || body.username || '').trim();
      const idLow = idRaw.toLowerCase();
      const u = idLow.indexOf('@') > -1 ? db.users.find(x => x.email === idLow) : byName(idLow);
      if (!u) {
        cleanPending();
        if (db.pending[idLow]) {
          return send(res, 403, { error: 'Pehle Gmail wala code dalke ID banao.', needVerify: true, username: idLow });
        }
        checkUserPassword({ passwordSalt: 'gw-dummy-salt-0000', passwordHash: 's2$' + '0'.repeat(64) }, body.password || '');
        return send(res, 401, { error: 'ID ya password galat hai — check karke phir try karo.' });
      }
      if ((u.lockUntil || 0) > Date.now()) return send(res, 429, { error: 'Bahut baar galat password dala — 10 minute baad try karo.' });
      if (!checkUserPassword(u, body.password || '')) {
        u.loginFails = (u.loginFails || 0) + 1;
        if (u.loginFails >= 5) { u.lockUntil = Date.now() + 10 * 60 * 1000; u.loginFails = 0; await saveDb(); return send(res, 429, { error: 'Bahut baar galat password dala — 10 minute baad try karo.' }); }
        await saveDb();
        return send(res, 401, { error: 'ID ya password galat hai — check karke phir try karo.' });
      }
      if (u.blocked) return send(res, 403, { error: 'Account blocked hai.' });
      if (u.email && !u.emailVerified) return send(res, 403, { error: 'Pehle email verify karo.', needVerify: true, username: u.username });
      u.loginFails = 0; u.lockUntil = 0;
      maybeRehashUser(u, body.password || '');
      u.lastLoginAt = Date.now();
      const out = loginResponse(u);
      await saveDb();
      return send(res, 200, out);
    }
    // v4.0: Password bhool gaye — Gmail par code, fir naya password
    if (p === '/api/auth/forgot/send' && req.method === 'POST') {
      if (!ipRate(res, req, 'forgot', 10, 10 * 60 * 1000)) return;
      // v4.3.2: jawab hamesha ek jaisa — Gmail registered hai ya nahi, ye
      // bahar wale ko pata nahi chalega. Code sirf asli account par jayega.
      if (!MAIL_CONFIGURED) return send(res, 503, { error: 'Abhi code nahi bhej pa rahe, thodi der baad try karo.' });
      const email = String(body.email || '').toLowerCase().trim();
      const u = db.users.find(x => x.email === email);
      if (u && emailOtpRateOk(email)) {
        const code = makeEmailOtp(email);
        await saveDb();
        await sendOtpEmail(email, code);
      }
      return send(res, 200, { ok: true });
    }
    if (p === '/api/auth/forgot/reset' && req.method === 'POST') {
      const email = String(body.email || '').toLowerCase().trim();
      const code = String(body.code || '').trim();
      if (!body.password || String(body.password).length < 6) return send(res, 400, { error: 'Password kam se kam 6 akshar ka rakho.' });
      const u = db.users.find(x => x.email === email);
      db.otpsEmail = db.otpsEmail || {};
      const vr = verifyOtpRec(db.otpsEmail, email, code, emailOtpHash);
      if (!vr.ok || !u) { await saveDb(); return send(res, 400, { error: vr.ok ? 'OTP nahi mila — pehle OTP mangao' : vr.error }); }
      setUserPassword(u, String(body.password));
      revokeUserTokens(u.username); // password badla = purane session band
      u.loginFails = 0; u.lockUntil = 0; u.emailVerified = true;
      await saveDb();
      return send(res, 200, { ok: true });
    }
    // v4.0: Purane account me Gmail jodo (optional)
    if (p === '/api/auth/link-email/send' && req.method === 'POST') {
      if (!ipRate(res, req, 'link-email', 10, 10 * 60 * 1000)) return;
      // v4.3.2: Gmail jodna sirf apne login session se hoga (dusre ke account
      // par apna Gmail lagakar kabza karna band)
      const u = needAuth(res, req, body, body.username); if (!u) return;
      const email = String(body.email || '').toLowerCase().trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return send(res, 400, { error: 'Sahi Gmail dalo.' });
      if (db.users.some(x => x.email === email && x.username !== u.username)) return send(res, 409, { error: 'Ye Gmail pehle se hai.' });
      if (!MAIL_CONFIGURED) return send(res, 503, { error: 'Abhi code nahi bhej pa rahe, thodi der baad try karo.' });
      if (!emailOtpRateOk(email)) return send(res, 429, { error: 'Bahut baar code manga liya — thoda ruk kar try karo.' });
      const code = makeEmailOtp(email);
      await saveDb();
      const sent = await sendOtpEmail(email, code);
      if (!sent) return send(res, 502, { error: 'Abhi code nahi bhej pa rahe, thodi der baad try karo.' });
      return send(res, 200, { ok: true });
    }
    if (p === '/api/auth/link-email/verify' && req.method === 'POST') {
      const u = needAuth(res, req, body, body.username); if (!u) return;
      const email = String(body.email || '').toLowerCase().trim();
      const code = String(body.code || '').trim();
      if (db.users.some(x => x.email === email && x.username !== u.username)) return send(res, 409, { error: 'Ye Gmail pehle se hai.' });
      db.otpsEmail = db.otpsEmail || {};
      const vr = verifyOtpRec(db.otpsEmail, email, code, emailOtpHash);
      if (!vr.ok) { await saveDb(); return send(res, 400, { error: vr.error }); }
      u.email = email; u.emailVerified = true;
      await saveDb();
      return send(res, 200, { ok: true, user: pubSelf(u) });
    }
    // ===== v3.7/v3.8: Number + OTP login (SMS-ready, Telegram dusra) =====
    if (p === '/api/otp/send' && req.method === 'POST') {
      if (!ipRate(res, req, 'otp-send', 10, 10 * 60 * 1000)) return;
      const phone = normPhone(body.phone);
      if (!phone) return send(res, 400, { error: 'sahi 10 digit wala mobile number dalo' });
      if (!otpRateOk(phone)) return send(res, 429, { error: 'bahut baar OTP manga liya — thoda ruk kar try karo' });
      // v3.8: SMS key ho to pehle SMS (4 ank ka OTP seedha msg me)
      if (process.env.FAST2SMS_API_KEY) {
        const smsCode = makeOtp(phone);
        await saveDb();
        if (await sendSmsOtp(phone, smsCode)) return send(res, 200, { ok: true, linked: true, via: 'sms' });
        // SMS fail — neeche Telegram fallback chalega (naya OTP banega)
      }
      await maybeImportTgPhotos(true); // link abhi-abhi hua ho to turant pakdo
      db.tgPhones = db.tgPhones || {};
      const chatId = db.tgPhones[phone];
      if (chatId) {
        const code = await sendOtpToChat(phone, chatId);
        const out = { ok: true, linked: true, via: 'telegram' };
        if (process.env.GW_DEV_OTP === '1') out.devCode = code; // sirf local test me (live par kabhi nahi)
        return send(res, 200, out);
      }
      // Number link nahi hai — link code do, baccha bot me code + number share karega
      db.pendingLinks = db.pendingLinks || {};
      let linkCode = '';
      do { linkCode = 'GW-' + String(crypto.randomInt(1000, 10000)); } while (db.pendingLinks[linkCode]);
      db.pendingLinks[linkCode] = { phone, at: Date.now(), chatId: 0, otpSent: false };
      // Purane pending links saaf karo (1 ghante se purane)
      const cutL = Date.now() - 60 * 60 * 1000;
      Object.keys(db.pendingLinks).forEach(k => { if ((db.pendingLinks[k].at || 0) < cutL) delete db.pendingLinks[k]; });
      await saveDb();
      return send(res, 200, { ok: false, needLink: true, linkCode });
    }
    if (p === '/api/otp/status' && req.method === 'GET') {
      const phone = normPhone(url.searchParams.get('phone') || '');
      const linkCode = String(url.searchParams.get('linkCode') || '').toUpperCase().trim();
      await maybeImportTgPhotos(true);
      const linked = !!(phone && db.tgPhones && db.tgPhones[phone]);
      const pl = linkCode && db.pendingLinks ? db.pendingLinks[linkCode] : null;
      return send(res, 200, { ok: true, linked, otpSent: !!(pl && pl.otpSent) });
    }
    if (p === '/api/otp/verify' && req.method === 'POST') {
      const phone = normPhone(body.phone);
      const code = String(body.otp || '').trim();
      if (!phone || !/^\d{4}$/.test(code)) return send(res, 400, { error: '4-digit OTP dalo' });
      db.otps = db.otps || {};
      const vr = verifyOtpRec(db.otps, phone, code, otpHash);
      if (!vr.ok) { await saveDb(); return send(res, 400, { error: vr.error }); }
      const existing = db.users.find(x => x.phone === phone);
      if (existing) {
        if (existing.blocked) { await saveDb(); return send(res, 403, { error: 'account blocked hai' }); }
        existing.lastLoginAt = Date.now();
        const out = loginResponse(existing);
        await saveDb();
        return send(res, 200, out);
      }
      // Naya number — naam select karke profile banega
      db.phoneTokens = db.phoneTokens || {};
      const token = crypto.randomBytes(16).toString('hex');
      db.phoneTokens[token] = { phone, exp: Date.now() + 10 * 60 * 1000 };
      await saveDb();
      return send(res, 200, { ok: true, newUser: true, phoneToken: token });
    }
    // ===== v3.8: Email OTP login (pehla rasta) =====
    if (p === '/api/otp/email/send' && req.method === 'POST') {
      if (!ipRate(res, req, 'otp-email-send', 10, 10 * 60 * 1000)) return;
      const email = String(body.email || '').toLowerCase().trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return send(res, 400, { error: 'sahi email dalo (jaise naam@gmail.com)' });
      if (!MAIL_CONFIGURED) return send(res, 200, { ok: false, error: 'email_service_off' });
      if (!emailOtpRateOk(email)) return send(res, 429, { error: 'bahut baar OTP manga liya — thoda ruk kar try karo' });
      const code = makeEmailOtp(email);
      await saveDb();
      const sent = await sendOtpEmail(email, code);
      if (!sent) return send(res, 502, { error: 'email nahi gaya — phir try karo, ya number wala rasta use karo' });
      return send(res, 200, { ok: true, via: 'email' }); // OTP response me kabhi nahi jata
    }
    if (p === '/api/otp/email/verify' && req.method === 'POST') {
      const email = String(body.email || '').toLowerCase().trim();
      const code = String(body.otp || '').trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !/^\d{4}$/.test(code)) return send(res, 400, { error: 'email aur 4-digit OTP dalo' });
      db.otpsEmail = db.otpsEmail || {};
      const vr = verifyOtpRec(db.otpsEmail, email, code, emailOtpHash);
      if (!vr.ok) { await saveDb(); return send(res, 400, { error: vr.error }); }
      const existing = db.users.find(x => x.email === email);
      if (existing) {
        if (existing.blocked) { await saveDb(); return send(res, 403, { error: 'account blocked hai' }); }
        existing.emailVerified = true; // OTP ne email ka saboot de diya
        existing.lastLoginAt = Date.now();
        const out = loginResponse(existing);
        await saveDb();
        return send(res, 200, out);
      }
      db.emailTokens = db.emailTokens || {};
      const token = crypto.randomBytes(16).toString('hex');
      db.emailTokens[token] = { email, exp: Date.now() + 10 * 60 * 1000 };
      await saveDb();
      return send(res, 200, { ok: true, newUser: true, emailToken: token });
    }
    if (p === '/api/otp/profile' && req.method === 'POST') {
      const token = String(body.phoneToken || body.emailToken || '');
      const rec = (db.phoneTokens || {})[token] || (db.emailTokens || {})[token];
      if (!rec || Date.now() > (rec.exp || 0)) return send(res, 400, { error: 'session expire ho gaya — dobara OTP se login karo' });
      const name = String(body.name || '').trim().replace(/\s+/g, ' ').slice(0, 30);
      if (name.length < 2) return send(res, 400, { error: 'apna naam likho (kam se kam 2 akshar)' });
      if (rec.phone && db.users.some(x => x.phone === rec.phone)) return send(res, 409, { error: 'is number se pehle hi profile hai — OTP se login karo' });
      if (rec.email && db.users.some(x => x.email === rec.email)) return send(res, 409, { error: 'is email se pehle hi profile hai — OTP se login karo' });
      // Username: naam ka slug + 4 digit, unique
      let slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 16);
      if (slug.length < 2) slug = 'student';
      if (!/^[a-z]/.test(slug)) slug = 's' + slug;
      let username = '';
      for (let i = 0; i < 40 && !username; i++) {
        const cand = slug + String(crypto.randomInt(1000, 10000));
        if (!byName(cand)) username = cand;
      }
      if (!username) return send(res, 500, { error: 'username nahi ban paya — dobara try karo' });
      const u = { id: db.seq++, username, name, bio: '', email: rec.email || '', emailVerified: !!rec.email,
        phone: rec.phone || '', avatar: initialAvatar(name),
        passwordHash: hash('otp-' + crypto.randomBytes(8).toString('hex')),
        verified: false, blocked: false,
        followers: [], following: [], acceptedChats: [], blockedUsers: [], chatCleared: {}, lastSeen: 0, note: '', noteAt: 0, createdAt: Date.now(), avatarVer: Date.now(), lastLoginAt: Date.now() };
      db.users.push(u);
      if (db.phoneTokens) delete db.phoneTokens[token];
      if (db.emailTokens) delete db.emailTokens[token];
      const out = loginResponse(u); out.created = true;
      await saveDb();
      return send(res, 201, out);
    }
    if (p === '/api/leaderboard' && req.method === 'GET') {
      const test = String(url.searchParams.get('test') || '').slice(0, 60);
      const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit') || 10) || 10));
      if (!test) return send(res, 400, { error: 'test chahiye' });
      const lb = leaderboardFor(test, limit);
      return send(res, 200, { ok: true, test, top: lb.top, totalStudents: lb.totalStudents });
    }
    // ---- v3.8: Scheduled Live Test (prize wala) ----
    if (p === '/api/live-test/current' && req.method === 'GET') {
      // myResult sirf token wale user ka — dusre ka result mangna band
      const au = authUser(req, {});
      return send(res, 200, livePublic(url.searchParams.get('class') || url.searchParams.get('cls') || 'deled', au ? au.username : ''));
    }
    if (p === '/api/live-test/submit' && req.method === 'POST') {
      const u = needAuth(res, req, body, body.username); if (!u) return;
      const t = (db.liveTests || []).find(x => String(x.id) === String(body.liveId));
      if (!t) return send(res, 404, { error: 'Live Test nahi mila' });
      const now = Date.now();
      if (now < t.startsAt) return send(res, 400, { error: 'Live Test abhi shuru nahi hua' });
      if (now > t.endsAt) return send(res, 400, { error: 'Live Test khatam ho gaya — ab submit nahi hoga' });
      if (!db.liveResults || typeof db.liveResults !== 'object') db.liveResults = {};
      if (!db.liveResults[t.id]) db.liveResults[t.id] = {};
      if (db.liveResults[t.id][u.username]) {
        const rows0 = liveRankList(t.id);
        const me0 = rows0.find(r => r.username === u.username);
        return send(res, 409, { error: 'Tum ye Live Test de chuke ho — ek hi attempt milta hai', already: true,
          score: me0.score, total: me0.total, rank: me0.rank, totalStudents: rows0.length, prize: prizeForRank(t.prizes, me0.rank) });
      }
      const rawAns = Array.isArray(body.answers) ? body.answers : [];
      const answers = t.questions.map((q, i) => { const v = Number(rawAns[i]); return (Number.isInteger(v) && v >= 0 && v <= 3) ? v : -1; });
      let score = 0;
      t.questions.forEach((q, i) => { if (answers[i] === q.ans) score++; });
      db.liveResults[t.id][u.username] = { score, total: t.questions.length, at: now, answers };
      const rows = applyLiveTicks(t.id);
      const me = rows.find(r => r.username === u.username);
      const top3rows = rows.slice(0, 3);
      if (!Array.isArray(db.testResults)) db.testResults = [];
      db.testResults.push({ username: u.username, test: t.title, score, total: t.questions.length, pct: t.questions.length ? Math.round(score * 100 / t.questions.length) : 0, rank: me.rank, at: now });
      if (db.testResults.length > 3000) db.testResults = db.testResults.slice(-3000);
      await saveDb();
      return send(res, 200, { ok: true, score, total: t.questions.length, rank: me.rank, totalStudents: rows.length,
        prize: prizeForRank(t.prizes, me.rank), tier: liveTickTierFor(me),
        liveTick: (u.liveTick && u.liveTick.until > Date.now()) ? { tier: u.liveTick.tier, until: u.liveTick.until } : null,
        top3: top3rows.map(r => ({ rank: r.rank, username: r.username, name: r.name, score: r.score, total: r.total, prize: prizeForRank(t.prizes, r.rank), tier: liveTickTierFor(r) })) });
    }
    // ---- v4.3: Quiz Challenge 1v1 (30 sawal, apni class/stream ke andar) ----
    if (p === '/api/challenge/create' && req.method === 'POST') {
      const u = needAuth(res, req, body, body.username); if (!u) return;
      if (!userRate(res, u.username, 'challenge-create', 10, 10 * 60 * 1000)) return;
      const cls = String(body.cls || '');
      if (['deled', 'class10', 'class12'].indexOf(cls) < 0) return send(res, 400, { error: 'class galat hai' });
      const stream = cls === 'class12' ? String(body.stream || '') : '';
      if (cls === 'class12' && ['science', 'arts', 'commerce'].indexOf(stream) < 0) return send(res, 400, { error: 'stream chuno' });
      const rawQ = Array.isArray(body.questions) ? body.questions : [];
      if (rawQ.length !== 30) return send(res, 400, { error: 'Challenge me 30 sawal chahiye' });
      const questions = [];
      for (const q of rawQ) {
        if (!q || typeof q.q !== 'string' || !Array.isArray(q.opts) || q.opts.length < 2) return send(res, 400, { error: 'sawal galat hai' });
        // v4.3.2: sahi jawab SERVER ke bank se — challenge banane wala galat
        // ans bhejkar dusre ko hara nahi sakta. Bank se bahar ka sawal reject.
        const bankAns = gwBankAns(q.q, q.opts);
        if (bankAns < 0 || bankAns >= q.opts.length) return send(res, 400, { error: 'sawal bank se nahi hai — app update karke phir try karo' });
        questions.push({ id: String(q.id || ('q' + questions.length)).slice(0, 80), sub: String(q.sub || '').slice(0, 40), q: String(q.q).slice(0, 600), opts: q.opts.map(o => String(o).slice(0, 300)), ans: bankAns, sol: String(q.sol || '').slice(0, 600) });
      }
      chSweep();
      chStore().forEach(c => { if (c.creator.username === u.username && c.status === 'open') c.status = 'cancelled'; });
      const ch = { id: 'ch' + (db.seq = (db.seq || 1) + 1), cls, stream, creator: { username: u.username, name: u.name || u.username }, questions, status: 'open', createdAt: Date.now(), opponent: null, results: {}, progress: {} };
      chStore().push(ch);
      if (chStore().length > 200) db.challenges = chStore().slice(-200);
      await saveDb();
      return send(res, 200, { ok: true, id: ch.id, status: 'open', total: 30, botWaitMs: CH_BOT_WAIT_MS });
    }
    if (p === '/api/challenge/open' && req.method === 'GET') {
      const au = authUser(req, {}); if (!au) return send(res, 401, { error: 'Pehle login karo' });
      const cls = String(url.searchParams.get('cls') || '');
      const stream = String(url.searchParams.get('stream') || '');
      const me = au.username;
      if (chSweep()) await saveDb();
      const list = chStore().filter(c => c.status === 'open' && c.cls === cls && (cls !== 'class12' || c.stream === stream) && c.creator.username !== me)
        .map(c => ({ id: c.id, creator: c.creator.username, creatorName: c.creator.name, cls: c.cls, stream: c.stream || '', total: c.questions.length, createdAt: c.createdAt }));
      const mine = chStore().filter(c => c.creator.username === me && (c.status === 'open' || c.status === 'active'))
        .map(c => ({ id: c.id, status: c.status, opponentName: c.opponent ? c.opponent.name : '', opponentBot: !!(c.opponent && c.opponent.bot), createdAt: c.createdAt }));
      return send(res, 200, { ok: true, count: list.length, challenges: list, mine });
    }
    if (p === '/api/challenge/accept' && req.method === 'POST') {
      const u = needAuth(res, req, body, body.username); if (!u) return;
      const ch = chById(body.id);
      if (!ch) return send(res, 404, { error: 'Challenge nahi mila' });
      if (chMaybeBot(ch)) { await saveDb(); return send(res, 409, { error: 'Computer pehle hi aa gaya — naya challenge banao' }); }
      if (ch.status !== 'open') return send(res, 409, { error: 'Ye challenge ab open nahi hai' });
      if (ch.creator.username === u.username) return send(res, 400, { error: 'Apna hi challenge accept nahi kar sakte' });
      const cls = String(body.cls || ''), stream = String(body.stream || '');
      if (cls !== ch.cls || (ch.cls === 'class12' && stream !== ch.stream)) return send(res, 403, { error: 'Ye challenge tumhari class ka nahi hai' });
      ch.opponent = { username: u.username, name: u.name || u.username, bot: false };
      ch.status = 'active'; ch.acceptedAt = Date.now();
      await saveDb();
      return send(res, 200, chStateFor(ch, u.username));
    }
    if (p === '/api/challenge/state' && req.method === 'GET') {
      const au = authUser(req, {}); if (!au) return send(res, 401, { error: 'Pehle login karo' });
      const ch = chById(url.searchParams.get('id'));
      if (!ch) return send(res, 404, { error: 'Challenge nahi mila' });
      const me = au.username;
      let changed = chMaybeBot(ch);
      if (chFinish(ch)) changed = true;
      if (changed) await saveDb();
      return send(res, 200, chStateFor(ch, me));
    }
    if (p === '/api/challenge/progress' && req.method === 'POST') {
      const u = needAuth(res, req, body, body.username); if (!u) return;
      const ch = chById(body.id);
      if (!ch) return send(res, 404, { error: 'Challenge nahi mila' });
      if (u.username !== ch.creator.username && !(ch.opponent && !ch.opponent.bot && u.username === ch.opponent.username)) return send(res, 403, { error: 'Tum is challenge me nahi ho' });
      if (!ch.progress || typeof ch.progress !== 'object') ch.progress = {};
      ch.progress[u.username] = Math.max(0, Math.min(ch.questions.length, Number(body.answered) || 0));
      await saveDb();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/challenge/submit' && req.method === 'POST') {
      const u = needAuth(res, req, body, body.username); if (!u) return;
      const ch = chById(body.id);
      if (!ch) return send(res, 404, { error: 'Challenge nahi mila' });
      const isP = u.username === ch.creator.username || (ch.opponent && !ch.opponent.bot && u.username === ch.opponent.username);
      if (!isP) return send(res, 403, { error: 'Tum is challenge me nahi ho' });
      if (ch.results[u.username]) return send(res, 200, chStateFor(ch, u.username));
      const rawAns = Array.isArray(body.answers) ? body.answers : [];
      const answers = ch.questions.map((q, i) => { const v = Number(rawAns[i]); return (Number.isInteger(v) && v >= 0 && v < q.opts.length) ? v : -1; });
      ch.results[u.username] = { score: chScoreOf(ch, answers), total: ch.questions.length, answers, timeMs: Math.max(0, Number(body.timeMs) || 0), at: Date.now() };
      chFinish(ch);
      await saveDb();
      return send(res, 200, chStateFor(ch, u.username));
    }
    if (p === '/api/users' && req.method === 'GET') {
      // v3.9 BLOCK (jodi-wise): ?user=me ho to sirf USI jodi me chhupao —
      // jise maine block kiya, aur jisne mujhe block kiya, dono mujhe nahi
      // dikhenge. Baaki sab ko sab normal dikhte hain (global kuch nahi).
      const meU = authUser(req, {});
      let list = db.users.filter(u => !u.blocked);
      if (meU) list = list.filter(u => u.username === meU.username || !blockedEither(meU, u));
      return send(res, 200, { users: list.map(u => pubFor(u, meU ? meU.username : '')) });
    }
    if (p === '/api/search' && req.method === 'GET') {
      // v3.9: username/naam search (partial + exact). Block jodi dono taraf
      // chhupi rehti hai; teesre user ko sab normal dikhta hai.
      const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
      const meU = authUser(req, {});
      if (!q) return send(res, 200, { ok: true, users: [] });
      let hits = db.users.filter(u => !u.blocked &&
        (u.username.toLowerCase().indexOf(q) >= 0 || String(u.name || '').toLowerCase().indexOf(q) >= 0));
      if (meU) hits = hits.filter(u => u.username !== meU.username && !blockedEither(meU, u));
      hits.sort((a, b) => {
        const ea = a.username.toLowerCase() === q ? 0 : 1, eb = b.username.toLowerCase() === q ? 0 : 1;
        if (ea !== eb) return ea - eb;
        return a.username.localeCompare(b.username);
      });
      return send(res, 200, { ok: true, users: hits.slice(0, 30).map(u => pubFor(u, meU ? meU.username : '')) });
    }
    if (p === '/api/block' && req.method === 'POST') {
      const me = needAuth(res, req, body, body.user); if (!me) return;
      const other = byName(body.target);
      if (!other) return send(res, 404, { error: 'user nahi mila' });
      if (me.username === other.username) return send(res, 400, { error: 'khud ko block nahi kar sakte' });
      setUserBlock(me, other, true);
      await saveDb();
      return send(res, 200, { ok: true, blocked: true });
    }
    if (p === '/api/unblock' && req.method === 'POST') {
      const me = needAuth(res, req, body, body.user); if (!me) return;
      const other = byName(body.target);
      if (!other) return send(res, 404, { error: 'user nahi mila' });
      setUserBlock(me, other, false);
      await saveDb();
      return send(res, 200, { ok: true, blocked: false });
    }
    if (p === '/api/blocked' && req.method === 'GET') {
      const me = needAuth(res, req, {}, url.searchParams.get('user')); if (!me) return;
      const users = (me.blockedUsers || []).map(n => byName(n)).filter(Boolean).map(pub);
      return send(res, 200, { ok: true, users });
    }
    if (p === '/api/profile' && req.method === 'POST') {
      // Profile update: sirf wahi fields badlo jo body me bheje gaye hain
      // (name / bio / avatar). Avatar data URL ho sakta hai — ~700KB tak ki
      // string allow hai, usse badi reject (400). pub() me name/bio/avatar
      // pehle se shamil hain, to response me updated profile turant dikhta hai.
      const u = needAuth(res, req, body, body.username); if (!u) return;
      if (body.avatar !== undefined) {
        if (typeof body.avatar !== 'string' || body.avatar.length > 700 * 1024) {
          return send(res, 400, { error: 'avatar bahut bada hai (max ~700KB)' });
        }
        if (body.avatar && !validImageRef(body.avatar)) {
          return send(res, 400, { error: 'photo sahi nahi hai — dusri photo try karo' });
        }
      }
      if (body.name !== undefined) u.name = String(body.name).slice(0, 40);
      if (body.bio !== undefined) u.bio = String(body.bio).slice(0, 300);
      if (body.avatar !== undefined) {
        // v3.8 FIX: apni hi /api/avatar URL ko avatar bana kar save mat karo
        // (purane client se ye aa sakta tha — usse photo redirect-loop me
        // toot jata tha). Sirf data-URL ya bahari photo URL hi save ho.
        if (String(body.avatar).indexOf('/api/avatar') < 0) {
          if (u.avatar !== body.avatar) { u.avatar = body.avatar; u.avatarVer = Date.now(); }
        }
      }
      await saveDb();
      return send(res, 200, { ok: true, user: pubSelf(u) });
    }
    if (p === '/api/profile/name' && req.method === 'POST') {
      // Display name badlo (username wahi rehta hai). v4.3.2: token lazmi.
      const u = needAuth(res, req, body, body.username); if (!u) return;
      const nm = String(body.name || '').trim().slice(0, 40);
      if (!nm) return send(res, 400, { error: 'naam khali nahi ho sakta' });
      u.name = nm; await saveDb();
      return send(res, 200, { ok: true, user: pubSelf(u) });
    }
    if (p === '/api/profile/rename' && req.method === 'POST') {
      // KHUD ka username badlo (owner/rename se alag — wo sirf display name
      // badalta hai aur owner power mangta hai). Validation: 3-20 chars,
      // sirf lowercase akshar/number/dot/underscore, dot se shuru/khatm
      // nahi. Dusra user ya pending signup pehle se rakhta ho to 409.
      // Wahi username ho to no-op 200. Badalne par cascadeUsernameRename
      // pure db me purana username naye se badal deta hai.
      const u = needAuth(res, req, body, body.username); if (!u) return;
      const nu = String(body.newUsername || '').toLowerCase().trim();
      if (!USERNAME_RE.test(nu) || nu.endsWith('.') || badKey(nu)) {
        return send(res, 400, { error: 'username galat hai' });
      }
      if (nu === u.username) return send(res, 200, { ok: true, user: pubSelf(u), username: nu });
      if (byName(nu)) return send(res, 409, { error: 'ye username kisi aur ka hai' });
      if (db.pending && db.pending[nu]) return send(res, 409, { error: 'ye username kisi aur ka hai' });
      const oldUn = u.username;
      cascadeUsernameRename(oldUn, nu);
      await saveDb();
      return send(res, 200, { ok: true, user: pubSelf(u), username: nu, oldUsername: oldUn });
    }
    if (p === '/api/note' && req.method === 'POST') {
      const u = needAuth(res, req, body, body.username); if (!u) return;
      const nt = String(body.note || '').trim().slice(0, 60);
      const song = String(body.song || '').trim().slice(0, 40);
      const loc = String(body.loc || '').trim().slice(0, 40);
      const sticker = String(body.sticker || '').trim().slice(0, 24);
      const has = !!(nt || song || loc || sticker);
      u.note = nt;
      u.noteSong = song;
      u.noteSongTitle = String(body.songTitle || '').trim().slice(0, 80);
      u.noteSongArtist = String(body.songArtist || '').trim().slice(0, 60);
      u.noteClipStart = Math.max(0, Math.min(3600, Number(body.clipStart) || 0));
      u.noteLoc = loc;
      u.noteSticker = sticker;
      u.noteAudience = ['everyone', 'followers', 'close'].includes(body.audience) ? body.audience : 'everyone';
      u.noteAt = has ? Date.now() : 0;
      u.noteLikes = [];
      await saveDb();
      return send(res, 200, { ok: true, note: u.note, noteAt: u.noteAt, noteSong: u.noteSong, noteClipStart: u.noteClipStart });
    }
    if (p === '/api/note/like' && req.method === 'POST') {
      const me = needAuth(res, req, body, body.username); if (!me) return;
      const target = byName(body.target);
      if (!target) return send(res, 404, { error: 'user nahi mila' });
      if (me.username === target.username) return send(res, 400, { error: 'Apne note ko like nahi kar sakte' });
      if (!noteActive(target) || !noteVisibleTo(target, me.username)) return send(res, 404, { error: 'Note nahi hai' });
      const blocked = (a, b) => Array.isArray(a.blockedUsers) && a.blockedUsers.includes(b.username);
      if (blocked(me, target) || blocked(target, me)) return send(res, 403, { error: 'Block hai' });
      if (!Array.isArray(target.noteLikes)) target.noteLikes = [];
      const at = target.noteLikes.indexOf(me.username);
      if (at >= 0) target.noteLikes.splice(at, 1); else target.noteLikes.push(me.username);
      await saveDb();
      return send(res, 200, { ok: true, count: target.noteLikes.length, likedByMe: at < 0 });
    }
    if (p === '/api/note/likes' && req.method === 'GET') {
      const au = authUser(req, {});
      const meName = au ? au.username : '';
      const target = byName(url.searchParams.get('target'));
      if (!target) return send(res, 404, { error: 'user nahi mila' });
      const me = byName(meName);
      const blocked = (a, b) => a && Array.isArray(a.blockedUsers) && a.blockedUsers.includes(b.username);
      if (me && me.username !== target.username && (blocked(me, target) || blocked(target, me))) return send(res, 403, { error: 'Block hai' });
      if (meName !== target.username && !noteVisibleTo(target, meName)) return send(res, 404, { error: 'Note nahi hai' });
      const likers = noteActive(target) && Array.isArray(target.noteLikes) ? target.noteLikes : [];
      const out = { ok: true, count: likers.length, likedByMe: likers.includes(meName) };
      if (meName === target.username) out.likers = likers.slice();
      return send(res, 200, out);
    }
    if (p === '/api/presence' && req.method === 'POST') {
      // Presence heartbeat: app khula hai to har kuch second me ping aata
      // hai — lastSeen update hota hai, jisse DM list me "online" sirf unhi
      // ko dikhe jo sach me abhi app me hain. DB write bachane ke liye
      // saveDb sirf tab hota hai jab pichhla lastSeen 30 second se purana
      // ho; warna sirf memory update karke ok bhej dete hain.
      const u = needAuth(res, req, body, body.username); if (!u) return;
      const now = Date.now();
      const prev = typeof u.lastSeen === 'number' ? u.lastSeen : 0;
      u.lastSeen = now;
      if (now - prev > 30 * 1000) await saveDb();
      return send(res, 200, { ok: true, lastSeen: u.lastSeen });
    }
    if (p === '/api/stories' && req.method === 'POST') {
      // Story lagana: 24 ghante tak rehti hai. Image string chahiye
      // (data URL, ~1.5MB tak). views me dekhene walon ke username jama hote hain.
      const me = needAuth(res, req, body, body.username); if (!me) return;
      if (!userRate(res, me.username, 'stories', 10, 10 * 60 * 1000)) return;
      const hasVideo = typeof body.video === 'string' && validVideoRef(body.video);
      if (!hasVideo && (typeof body.image !== 'string' || !body.image || body.image.length > 1.5 * 1024 * 1024 || !validImageRef(body.image))) {
        return send(res, 400, { error: 'story image chahiye (max ~1.5MB)' });
      }
      db.stories = db.stories || [];
      const story = { id: db.seq++, username: me.username, image: hasVideo ? '' : body.image,
        caption: body.caption ? String(body.caption).slice(0, 300) : '', at: Date.now(), views: [], likes: [] };
      if (typeof body.song === 'string' && /^https?:\/\/[^\s"'<>]+$/.test(body.song) && body.song.length < 400) story.song = body.song;
      if (hasVideo) {
        // Story video bhi Telegram par — blob me nahi. Fail ho to chhota
        // (<6MB) blob me, warna reject.
        const b64 = body.video.split(',')[1] || '';
        const buf = Buffer.from(b64, 'base64');
        let fid = null;
        if (buf.length > 0 && buf.length < 49 * 1024 * 1024) {
          try { fid = await tgUploadVideo(buf, '@' + me.username + ' ki story'); } catch (e) { fid = null; }
        }
        if (fid) { story.telegramFileId = fid; story.tgKind = 'video'; }
        else if (body.video.length <= 6 * 1024 * 1024) { story.video = body.video; }
        else return send(res, 400, { error: 'Story video bahut bada hai — chhoti video try karo' });
      }
      db.stories.push(story);
      await saveDb();
      return send(res, 201, { ok: true, story });
    }
    if (p === '/api/admin/import-gods' && req.method === 'POST') {
      // Bhagwan (Wikimedia) seed photos ko Telegram par copy karo — Wikimedia
      // seedha hotlink par 429 deta hai, isliye app me photo nahi khulti thi.
      // Ek call me max 6; bache hue ke liye dobara call karo (idempotent).
      if (!isAdmin) return send(res, 401, { error: 'admin key galat' });
      const gods = db.posts.filter(x => x.image && x.image.indexOf('wikimedia') >= 0 && !x.telegramFileId);
      let done = 0;
      for (const post of gods.slice(0, 6)) {
        const cleanUrl = post.image.split('?')[0];
        const j = await tgCall('sendPhoto', { chat_id: TG_CHAT, photo: cleanUrl, caption: '🙏 GramWasi bhagwan photo — ' + (post.caption || '') });
        const ph = j && j.result && j.result.photo;
        if (ph) { post.telegramFileId = ph[ph.length - 1].file_id; post.image = ''; done++; }
      }
      if (done) await saveDb();
      return send(res, 200, { ok: true, done, remaining: gods.length - done });
    }
    if (p === '/api/owner/rename' && req.method === 'POST') {
      const by = needOwner(res, req, body); if (!by) return;
      const t = byName(body.target);
      const nm = String(body.name || '').trim().slice(0, 40);
      if (!t || !nm) return send(res, 400, { error: 'target ya naam galat hai' });
      t.name = nm; await saveDb();
      return send(res, 200, { ok: true, user: pub(t) });
    }
    if (p === '/api/owner/verify' && req.method === 'POST') {
      const by = needOwner(res, req, body); if (!by) return;
      const t = byName(body.target);
      if (!t) return send(res, 404, { error: 'user nahi mila' });
      t.verified = !!body.verified; await saveDb();
      return send(res, 200, { ok: true, user: pub(t) });
    }
    if (p === '/api/owner/delete-post' && req.method === 'POST') {
      const by = needOwner(res, req, body); if (!by) return;
      const idx = db.posts.findIndex(x => String(x.id) === String(body.postId));
      if (idx < 0) return send(res, 404, { error: 'post nahi mila' });
      db.posts.splice(idx, 1); await saveDb();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/stories' && req.method === 'GET') {
      // Sirf pichhle 24 ghante ki stories, user ke hisaab se group karke —
      // sabse nayi story wala group sabse upar. Expire ho chuki stories
      // is read par db se hata bhi dete hain (aur kuch hata to save).
      db.stories = db.stories || [];
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      const before = db.stories.length;
      db.stories = db.stories.filter(s => s && typeof s.at === 'number' && s.at > cutoff);
      if (db.stories.length !== before) await saveDb();
      // v3.9 BLOCK (jodi-wise): token wala user ho to block-jodi ki stories chhupao.
      const meU = authUser(req, {});
      const byUser = {};
      db.stories.forEach(s => {
        if (meU && s.username !== meU.username) { const a = byName(s.username); if (a && blockedEither(meU, a)) return; }
        if (!byUser[s.username]) byUser[s.username] = [];
        byUser[s.username].push({ id: s.id, image: s.image, caption: s.caption || '', at: s.at, views: s.views || [], likes: Array.isArray(s.likes) ? s.likes : [], video: s.telegramFileId ? '/api/media?postId=' + s.id : (s.video || ''), song: s.song || '' });
      });
      const groups = Object.keys(byUser).map(username => {
        const items = byUser[username].slice().sort((a, b) => a.at - b.at);
        return { username, items, latest: items.length ? items[items.length - 1].at : 0 };
      }).sort((a, b) => b.latest - a.latest)
        .map(g => ({ username: g.username, items: g.items }));
      return send(res, 200, { ok: true, stories: groups });
    }
    if (p === '/api/stories/view' && req.method === 'POST') {
      // Story dekhi gayi: viewer ka username views me jodo (ek baar hi).
      // Khud ki story dekhne se view nahi badhta.
      const v = needAuth(res, req, body, body.viewer); if (!v) return;
      db.stories = db.stories || [];
      const story = db.stories.find(s => s.id === Number(body.storyId));
      if (!story) return send(res, 404, { error: 'story nahi mili' });
      const viewerName = v.username;
      const storyOwner = byName(story.username);
      if (storyOwner && blockedEither(v, storyOwner)) return send(res, 403, { error: 'Block hai' });
      if (!Array.isArray(story.views)) story.views = [];
      if (viewerName !== story.username && story.views.indexOf(viewerName) < 0) {
        story.views.push(viewerName);
        await saveDb();
      }
      return send(res, 200, { ok: true, views: story.views.length });
    }
    if (p === '/api/stories/like' && req.method === 'POST') {
      // Story like toggle: like hai to hat jata hai, nahi hai to lag jata
      // hai. likes me username rehte hain; response me final state + kul
      // count. Khud ki story like karna bhi chalega (koi special case nahi).
      const u = needAuth(res, req, body, body.username); if (!u) return;
      db.stories = db.stories || [];
      const story = db.stories.find(s => s.id === Number(body.storyId));
      if (!story) return send(res, 404, { error: 'story nahi mili' });
      const storyOwner = byName(story.username);
      if (storyOwner && blockedEither(u, storyOwner)) return send(res, 403, { error: 'Block hai' });
      if (!Array.isArray(story.likes)) story.likes = [];
      const i = story.likes.indexOf(u.username);
      let liked;
      if (i >= 0) { story.likes.splice(i, 1); liked = false; }
      else { story.likes.push(u.username); liked = true; }
      await saveDb();
      return send(res, 200, { ok: true, liked, likes: story.likes.length });
    }
    if (p === '/api/admin/set-owner' && req.method === 'POST') {
      if (!isAdmin) return send(res, 401, { error: 'admin key chahiye' });
      const t = byName(body.username);
      if (!t) return send(res, 404, { error: 'user nahi mila' });
      db.owners = db.owners || [];
      const has = db.owners.indexOf(t.username) >= 0;
      if (body.owner && !has) db.owners.push(t.username);
      if (!body.owner && has) db.owners = db.owners.filter(x => x !== t.username);
      await saveDb();
      return send(res, 200, { ok: true, ownerPower: isOwnerUser(t) });
    }
    if (p === '/api/chat/delete-message' && req.method === 'POST') {
      const actor = needAuth(res, req, body, body.from); if (!actor) return;
      const idx = db.messages.findIndex(m => m.id === Number(body.messageId));
      if (idx < 0) return send(res, 404, { error: 'message nahi mila' });
      if (db.messages[idx].from !== actor.username && !isOwnerUser(actor)) return send(res, 403, { error: 'sirf apna message delete hoga' });
      db.messages.splice(idx, 1); await saveDb();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/chat/edit-message' && req.method === 'POST') {
      const editor = needAuth(res, req, body, body.from); if (!editor) return;
      const m = db.messages.find(x => x.id === Number(body.messageId));
      if (!m) return send(res, 404, { error: 'message nahi mila' });
      const ownerEdit = m.from !== editor.username && isOwnerUser(editor);
      if (m.from !== editor.username && !ownerEdit) return send(res, 403, { error: 'sirf apna message edit hoga' });
      const nt = String(body.text || '').trim().slice(0, 1000);
      if (!nt || nt.indexOf('ttt:') === 0 || m.text.indexOf('ttt:') === 0 || m.kind) return send(res, 400, { error: 'ye message edit nahi hoga' });
      m.text = nt; m.edited = true; if (ownerEdit) m.editedBy = editor.username; await saveDb();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/chat/react' && req.method === 'POST') {
      // v2.0: Message reaction ab SABKE liye hai — lekin sirf wahi user react
      // kar sakta hai jo is conversation ka hissa hai (message usne bheja ho
      // ya use aaya ho). Reaction per-user map me rehti hai; wahi emoji
      // dobara bhejne par apni reaction hat jati hai (toggle), dusri emoji
      // bhejne par badal jati hai, aur emoji:"" bhi hatane ka tareeka hai.
      const by = needAuth(res, req, body, body.by); if (!by) return;
      const m = db.messages.find(x => x.id === Number(body.messageId));
      if (!m) return send(res, 404, { error: 'message nahi mila' });
      if (m.from !== by.username && m.to !== by.username) return send(res, 403, { error: 'is chat me reaction nahi de sakte' });
      const em = String(body.emoji || '');
      if (em && ['❤️','😂','👍','😮','🔥'].indexOf(em) < 0) return send(res, 400, { error: 'emoji allowed nahi' });
      const rx = msgReactions(m);
      if (!em || rx[by.username] === em) delete rx[by.username];
      else rx[by.username] = em;
      if (Object.keys(rx).length) m.reactions = rx; else delete m.reactions;
      await saveDb();
      return send(res, 200, { ok: true, reactions: m.reactions || {} });
    }
    if (p === '/api/yt/like' && req.method === 'POST') {
      // v2.2: YouTube Shorts likes ka server record — "Liked by
      // friends" bubbles ke liye. db.ytLikes = { videoId: [usernames] },
      // sabse recent aakhir me, per video cap 50.
      const u = needAuth(res, req, body, body.username); if (!u) return;
      const vid = String(body.videoId || '');
      if (!/^[A-Za-z0-9_-]{6,20}$/.test(vid)) return send(res, 400, { error: 'videoId sahi nahi' });
      if (!db.ytLikes || typeof db.ytLikes !== 'object' || Array.isArray(db.ytLikes)) db.ytLikes = {};
      let list = Array.isArray(db.ytLikes[vid]) ? db.ytLikes[vid].filter(x => x !== u.username) : [];
      if (body.liked) list.push(u.username);
      if (list.length > 50) list = list.slice(-50);
      if (list.length) db.ytLikes[vid] = list; else delete db.ytLikes[vid];
      await saveDb();
      return send(res, 200, { ok: true, videoId: vid, likes: db.ytLikes[vid] || [] });
    }
    if (p === '/api/yt/likes' && req.method === 'GET') {
      return send(res, 200, { ok: true, likes: db.ytLikes || {} });
    }
    if (p === '/api/crown' && req.method === 'POST') {
      // Game series jeetne par Taj: user par 10 minute ke liye crown.
      // Followers/following ko users list (pub) se har jagah dikhega.
      const u = needAuth(res, req, body, body.username); if (!u) return;
      u.crownUntil = Date.now() + 10 * 60 * 1000;
      await saveDb();
      return send(res, 200, { ok: true, crownUntil: u.crownUntil });
    }
    if (p === '/api/chat/clear-game' && req.method === 'POST') {
      // Naya game shuru hone par purane saare ttt: messages dono taraf se saaf.
      const actor = needAuth(res, req, body, body.user); if (!actor) return;
      const a = actor.username, b = String(body.with || '');
      if (!b) return send(res, 400, { error: 'user/with chahiye' });
      db.messages = db.messages || [];
      const before = db.messages.length;
      db.messages = db.messages.filter(m => !(((m.from === a && m.to === b) || (m.from === b && m.to === a)) && typeof m.text === 'string' && m.text.indexOf('ttt:') === 0));
      const removed = before - db.messages.length;
      if (removed) await saveDb();
      return send(res, 200, { ok: true, removed });
    }
    if (p === '/api/keys' && req.method === 'POST') {
      // End-to-end encryption: user ki PUBLIC key server par rakhi jati hai.
      // Private key sirf user ke phone par rehti hai — server (aur Telegram
      // backup) ko sirf encrypted (cipher) message milta hai, asli text kabhi nahi.
      const u = needAuth(res, req, body, body.username); if (!u) return;
      if (typeof body.publicKey !== 'string' || body.publicKey.length > 4000) {
        return send(res, 400, { error: 'bad key' });
      }
      u.publicKey = body.publicKey; await saveDb();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/follow' && req.method === 'POST') {
      // Do mode: (1) body.action = "follow" | "unfollow" ho to state EXPLICIT
      // set hoti hai — idempotent (pehle se follow hai to follow hi rehta hai,
      // toggle nahi hota; v8 app yahi bhejta hai taaki follow apne aap revert
      // na ho). (2) action na ho to purana TOGGLE behaviour (purane app
      // versions ke liye). Dono taraf ki list saath update hoti hai aur counts
      // pub() me lists ki length se bante hain — hamesha lists se sync.
      // Follow TRANSITION (nahi tha -> ho gaya) par target ko notification.
      // Kuch clients {user, target} naam bhej dete hain — from/to maujud na
      // ho to unhe alias ki tarah le lo. Contract wahi hai, sirf naam ki choot.
      const fromName = body.from || body.user;
      const toName = body.to || body.target;
      if (!fromName || !toName) return send(res, 400, { error: 'from aur to dono chahiye' });
      if (String(fromName).toLowerCase().trim() === String(toName).toLowerCase().trim()) {
        return send(res, 400, { error: 'khud ko follow nahi kar sakte' });
      }
      const me = needAuth(res, req, body, fromName); if (!me) return;
      const other = byName(toName);
      if (!other) return send(res, 404, { error: 'user nahi mila' });
      if (blockedEither(me, other)) return send(res, 403, { error: 'Block hai' });
      if (!Array.isArray(me.following)) me.following = [];
      if (!Array.isArray(other.followers)) other.followers = [];
      const wasFollowing = me.following.indexOf(other.username) >= 0;
      let following;
      if (body.action === 'follow') following = true;
      else if (body.action === 'unfollow') following = false;
      else following = !wasFollowing;
      if (following && !wasFollowing) {
        me.following.push(other.username);
        if (other.followers.indexOf(me.username) < 0) other.followers.push(me.username);
        db.notifications = db.notifications || [];
        db.notifications.push({ id: db.seq++, user: other.username, type: 'follow',
          from: me.username, createdAt: Date.now(), read: false });
      } else if (!following && wasFollowing) {
        me.following.splice(me.following.indexOf(other.username), 1);
        const j = other.followers.indexOf(me.username);
        if (j >= 0) other.followers.splice(j, 1);
      }
      await saveDb();
      return send(res, 200, { ok: true, following, user: pub(other), me: pubSelf(me) });
    }
    if (p === '/api/notifications' && req.method === 'GET') {
      // User ki notifications (abhi follow wali) — sabse nayi pehle, max 100.
      const meU2 = needAuth(res, req, {}, url.searchParams.get('user')); if (!meU2) return;
      const me = meU2.username;
      db.notifications = db.notifications || [];
      // v3.9 BLOCK (jodi-wise): block-jodi ke actor ki notifications chhupao.
      const meU = meU2;
      const list = db.notifications.filter(n => n.user === me)
        .filter(n => { if (!meU) return true; const a = byName(n.by || n.from || n.actor); return !a || !blockedEither(meU, a); })
        .slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 100);
      return send(res, 200, { ok: true, notifications: list });
    }
    if (p === '/api/notifications/read' && req.method === 'POST') {
      // User ki saari notifications read mark kar do.
      const me = needAuth(res, req, body, body.user); if (!me) return;
      db.notifications = db.notifications || [];
      db.notifications.forEach(n => { if (n.user === me.username) n.read = true; });
      await saveDb();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/block-user' && req.method === 'POST') {
      // User-level block (admin wale account-block se alag). blocked explicit
      // boolean ho to wahi set hota hai, na ho to toggle. Block karne par
      // follow DONO taraf se hat jata hai (main use follow nahi karta, wo
      // mujhe nahi karta) aur chat band ho jati hai (send par 403, chat read
      // par khali list, inbox se gayab).
      const me = needAuth(res, req, body, body.user); if (!me) return;
      const other = byName(body.target);
      if (!other) return send(res, 404, { error: 'user nahi mila' });
      if (me.username === other.username) return send(res, 400, { error: 'khud ko block nahi kar sakte' });
      if (!Array.isArray(me.blockedUsers)) me.blockedUsers = [];
      const has = me.blockedUsers.indexOf(other.username) >= 0;
      const blocked = body.blocked === undefined ? !has : !!body.blocked;
      if (blocked && !has) me.blockedUsers.push(other.username);
      if (!blocked && has) me.blockedUsers.splice(me.blockedUsers.indexOf(other.username), 1);
      if (blocked) {
        if (Array.isArray(me.following)) me.following = me.following.filter(n => n !== other.username);
        if (Array.isArray(me.followers)) me.followers = me.followers.filter(n => n !== other.username);
        if (Array.isArray(other.following)) other.following = other.following.filter(n => n !== me.username);
        if (Array.isArray(other.followers)) other.followers = other.followers.filter(n => n !== me.username);
      }
      await saveDb();
      return send(res, 200, { ok: true, blocked });
    }
    if (p === '/api/posts' && req.method === 'GET') {
      await maybeImportTgPhotos();
      // v3.9 BLOCK (jodi-wise): token wala user ho to block-jodi ke posts chhupao.
      const meU = authUser(req, {});
      let raw = db.posts.slice().reverse();
      if (meU) raw = raw.filter(x => { const a = byName(x.username); return !a || a.username === meU.username || !blockedEither(meU, a); });
      const posts = raw.map(x => serializePost(x, true));
      return send(res, 200, { posts });
    }
    if (p === '/api/posts' && req.method === 'POST') {
      const me = needAuth(res, req, body, body.username); if (!me) return;
      if (!userRate(res, me.username, 'posts', 10, 10 * 60 * 1000)) return;
      if (body.image) {
        const okRef = body.video ? validVideoRef(body.image) : validImageRef(body.image);
        if (!okRef) return send(res, 400, { error: 'photo/video sahi nahi hai — dobara try karo' });
      }
      const post = { id: db.seq++, username: me.username, image: body.image || '',
        caption: String(body.caption || '').slice(0, 500), likedBy: [], baseLikes: 0, comments: [], createdAt: Date.now() };
      if (body.video) post.video = true;
      // v16: reel ka video data (image field me data:video aata hai) Telegram
      // par store karo — DB blob me bada video nahi rakhenge. Fail ho to
      // chhota video (<8MB) hi blob me rakho, bada reject.
      if (body.video && typeof body.image === 'string' && body.image.startsWith('data:video')) {
        const b64 = body.image.split(',')[1] || '';
        const buf = Buffer.from(b64, 'base64');
        let fid = null;
        if (buf.length > 0 && buf.length < 49 * 1024 * 1024) {
          try { fid = await tgUploadVideo(buf, '@' + me.username + ': ' + (body.caption || 'reel')); } catch (e) { fid = null; }
        }
        if (fid) { post.telegramFileId = fid; post.tgKind = 'video'; post.image = ''; }
        else if (body.image.length > 8 * 1024 * 1024) {
          return send(res, 400, { error: 'Video bahut bada hai — 15MB se chhoti reel try karo' });
        }
      }
      db.posts.push(post); await saveDb();
      await tgStorePostImage(post); // response se PEHLE Telegram storage (Edge Functions par background kaam response ke baad mar jata hai)
      return send(res, 201, { post: serializePost(post) });
    }
    if (p === '/api/posts/like' && req.method === 'POST') {
      // Server-synced like toggle: likedBy me username jodo/hatao; jawab me
      // hamesha computed count (baseLikes + likedBy.length). postId number
      // (asli post) ya "pop*" string (seeded reel) dono chalega.
      const me = needAuth(res, req, body, body.username); if (!me) return;
      const post = db.posts.find(x => String(x.id) === String(body.postId));
      if (!post) return send(res, 404, { error: 'post ya user nahi mila' });
      const postOwner = byName(post.username);
      if (postOwner && blockedEither(me, postOwner)) return send(res, 403, { error: 'Block hai' });
      migratePost(post);
      const i = post.likedBy.indexOf(me.username);
      let liked;
      if (i >= 0) { post.likedBy.splice(i, 1); liked = false; }
      else { post.likedBy.push(me.username); liked = true; }
      await saveDb();
      return send(res, 200, { ok: true, liked, likes: (post.baseLikes || 0) + post.likedBy.length });
    }
    if (p === '/api/posts/comment' && req.method === 'POST') {
      const me = needAuth(res, req, body, body.username); if (!me) return;
      if (!userRate(res, me.username, 'comment', 30, 10 * 60 * 1000)) return;
      const post = db.posts.find(x => x.id === body.postId);
      if (!post || !body.text) return send(res, 400, { error: 'bad comment' });
      const postOwner = byName(post.username);
      if (postOwner && blockedEither(me, postOwner)) return send(res, 403, { error: 'Block hai' });
      post.comments.push({ username: me.username, text: String(body.text).slice(0, 500), at: Date.now() });
      await saveDb(); return send(res, 200, { comments: post.comments });
    }
    if (p === '/api/posts/delete' && req.method === 'POST') {
      // Apni post delete: sirf post ka malik hi hata sakta hai.
      const me = needAuth(res, req, body, body.username); if (!me) return;
      const post = db.posts.find(x => String(x.id) === String(body.postId));
      if (!post) return send(res, 404, { error: 'post ya user nahi mila' });
      if (post.username !== me.username) return send(res, 403, { error: 'ye tumhari post nahi hai' });
      db.posts = db.posts.filter(x => x !== post);
      db.reports = (db.reports || []).filter(r => String(r.postId) !== String(post.id));
      await saveDb(); return send(res, 200, { ok: true });
    }
    if (p === '/api/posts/report' && req.method === 'POST') {
      const me = needAuth(res, req, body, body.username); if (!me) return;
      const post = db.posts.find(x => String(x.id) === String(body.postId));
      if (!post) return send(res, 404, { error: 'post ya user nahi mila' });
      if (!Array.isArray(db.reports)) db.reports = [];
      db.reports.push({ id: db.seq++, postId: post.id, postUser: post.username, by: me.username, reason: String(body.reason || 'Other').slice(0, 60), at: Date.now() });
      await saveDb(); return send(res, 200, { ok: true });
    }
    if (p === '/api/chat' && req.method === 'GET') {
      const meU0 = needAuth(res, req, {}, url.searchParams.get('user')); if (!meU0) return;
      const me = meU0.username, other = url.searchParams.get('with');
      // Block jodi (kisi bhi taraf se) hai to chat khali dikhegi — dono
      // ek dusre ko nahi dekh payenge.
      const meU = byName(me), otherU = byName(other);
      if (meU && otherU && blockedEither(meU, otherU)) {
        return send(res, 200, { messages: [] });
      }
      // Maine chat delete (clear) ki hai to us time tak ke message mujhe nahi
      // dikhenge — sirf clear ke BAAD aaye hue dikhenge. Samne wale ko sab
      // dikhta rehta hai (uske apne chatCleared se faisla hota hai).
      const clearedAt = (meU && meU.chatCleared && otherU &&
        typeof meU.chatCleared[otherU.username] === 'number') ? meU.chatCleared[otherU.username] : 0;
      const msgs = db.messages.filter(m => {
        if (!((m.from === me && m.to === other) || (m.from === other && m.to === me))) return false;
        const at = typeof m.at === 'number' ? m.at : (m.createdAt || 0);
        return at > clearedAt;
      }).map(m => { const mu = chatMediaUrl(m); return mu ? Object.assign({}, m, { mediaUrl: mu }) : m; });
      return send(res, 200, { messages: msgs });
    }
    if (p === '/api/chat/accept' && req.method === 'POST') {
      // Message request accept: partner ko meri acceptedChats me jodo —
      // uski chat ab Requests se main inbox me chali jayegi.
      const me = needAuth(res, req, body, body.user); if (!me) return;
      const other = byName(body.with);
      if (!other) return send(res, 400, { error: 'user aur with dono chahiye' });
      if (blockedEither(me, other)) return send(res, 403, { error: 'Block hai' });
      if (!Array.isArray(me.acceptedChats)) me.acceptedChats = [];
      if (me.acceptedChats.indexOf(other.username) < 0) me.acceptedChats.push(other.username);
      await saveDb();
      return send(res, 200, { ok: true, acceptedChats: me.acceptedChats });
    }
    if (p === '/api/chat/inbox' && req.method === 'GET') {
      // Har partner ke saath ek conversation summary — sabse recent chat
      // sabse upar (lastAt DESC). Blocked partner bilkul nahi dikhte.
      // lastText sirf plaintext ka snippet hai; encrypted (enc) message ka
      // text server par hota hi nahi, isliye null.
      const me = needAuth(res, req, {}, url.searchParams.get('user')); if (!me) return;
      const blockedList = me.blockedUsers || [];
      const myFollowing = me.following || [];
      const convos = {};
      db.messages.forEach(m => {
        let partner = null;
        if (m.from === me.username) partner = m.to;
        else if (m.to === me.username) partner = m.from;
        if (!partner || partner === me.username) return;
        if (blockedList.indexOf(partner) >= 0) return;
        // v3.9: jisne MUJHE block kiya, uski chat bhi meri list me nahi.
        const pU = byName(partner);
        if (pU && (pU.blockedUsers || []).indexOf(me.username) >= 0) return;
        // Chat clear ki hai to us time tak ke message is summary me bilkul
        // nahi gine jayenge — koi message bacha hi nahi to conversation
        // entry bhi nahi banegi (inbox se gayab).
        const at = typeof m.at === 'number' ? m.at : (m.createdAt || 0);
        const clearedAt = (me.chatCleared && typeof me.chatCleared[partner] === 'number') ? me.chatCleared[partner] : 0;
        if (at <= clearedAt) return;
        const c = convos[partner] || (convos[partner] = { with: partner, lastAt: 0,
          lastFrom: null, lastKind: 'text', lastText: null, unread: 0,
          hasSent: false, iFollow: myFollowing.indexOf(partner) >= 0 });
        if (m.from === me.username) c.hasSent = true;
        if (m.to === me.username && m.read !== true) c.unread++;
        if (at >= c.lastAt) {
          c.lastAt = at; c.lastFrom = m.from;
          if (m.enc) { c.lastKind = 'enc'; c.lastText = null; }
          else if (m.kind === 'image') { c.lastKind = 'image'; c.lastText = '📷 Photo'; }
          else if (m.kind === 'voice') { c.lastKind = 'voice'; c.lastText = '🎤 Voice message'; }
          else if (String(m.text || '').startsWith('postshare:')) { c.lastKind = 'text'; c.lastText = '📸 Post share kiya'; }
          else if (String(m.text || '').startsWith('ytshare:')) { c.lastKind = 'text'; c.lastText = '🎬 Reel share kiya'; }
          else if (String(m.text || '').startsWith('profile:')) { c.lastKind = 'text'; c.lastText = '👤 Profile share kiya'; }
          else if (String(m.text || '').startsWith('call:')) { c.lastKind = 'text'; c.lastText = '📞 Call'; }
          else if (String(m.text || '').startsWith('voice:')) { c.lastKind = 'voice'; c.lastText = String(m.text).slice(0, 80); }
          else { c.lastKind = 'text'; c.lastText = String(m.text || '').slice(0, 80); }
        }
      });
      const conversations = Object.keys(convos).map(k => convos[k]).sort((a, b) => b.lastAt - a.lastAt);
      return send(res, 200, { ok: true, conversations });
    }
    if (p === '/api/chat/unread' && req.method === 'GET') {
      // Har partner ke kitne message unread hain (badge count ke liye).
      // Apne bheje hue message khud ke liye kabhi unread nahi hote — sirf
      // to===user wale gine jate hain.
      const meU = needAuth(res, req, {}, url.searchParams.get('user')); if (!meU) return;
      const me = meU.username;
      const clearedMap = (meU && meU.chatCleared) || {};
      const counts = {};
      let total = 0;
      db.messages.forEach(m => {
        if (m.to !== me || m.read === true) return;
        // Chat clear ke pehle ke message unread badge me nahi gine jayenge.
        const at = typeof m.at === 'number' ? m.at : (m.createdAt || 0);
        const clearedAt = typeof clearedMap[m.from] === 'number' ? clearedMap[m.from] : 0;
        if (at <= clearedAt) return;
        counts[m.from] = (counts[m.from] || 0) + 1; total++;
      });
      return send(res, 200, { ok: true, counts, total });
    }
    if (p === '/api/chat/read' && req.method === 'POST') {
      // Ek partner ke saare aaye hue message read mark kar do (chat khulte hi).
      const me = needAuth(res, req, body, body.user); if (!me) return;
      const other = byName(body.with);
      if (!body.with || !other) return send(res, 400, { error: 'user aur with dono chahiye' });
      db.messages.forEach(m => {
        if (m.from === other.username && m.to === me.username) m.read = true;
      });
      await saveDb();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/chat/delete' && req.method === 'POST') {
      // Chat delete (WhatsApp "delete for me" jaisa): sirf MERI taraf se
      // saaf hoti hai. Asli message delete NAHI hote — mere record par
      // chatCleared[partner] = abhi ka time lag jata hai, aur chat / inbox /
      // unread teeno us time tak ke message mere liye chhupa dete hain.
      // Samne wale ko uski poori chat waise ki waisi dikhti rehti hai.
      // Clear ke baad aaya naya message phir se dikhne lagega.
      const me = needAuth(res, req, body, body.user); if (!me) return;
      const other = byName(body.with);
      if (!body.with || !other) return send(res, 400, { error: 'user aur with dono chahiye' });
      if (!me.chatCleared || typeof me.chatCleared !== 'object') me.chatCleared = {};
      me.chatCleared[other.username] = Date.now();
      await saveDb();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/app-version' && req.method === 'GET') {
      // Force update: app is endpoint se latest/min version check karta hai.
      return send(res, 200, { ok: true, latest: 62, min: 62,
        apkUrl: 'https://raw.githubusercontent.com/sagargramwasi/gramwasi-server/main/GramWasi.apk',
        notes: 'Version 4.3.2 — Suraksha update: app aur majboot ho gaya hai. Update ke baad ek baar dobara login karna hoga.' });
    }
    // v4.2: D.El.Ed. PDF Folder — public list (admin panel se dali gayi PDF)
    if (p === '/api/pdfs' && req.method === 'GET') {
      const list = (db.pdfs || []).map(x => ({
        id: String(x.id), title: x.title || 'PDF',
        url: x.url ? String(x.url) : '',
        file: !x.url,
        size: x.size || 0,
        createdAt: x.createdAt || 0
      })).sort((a, b) => b.createdAt - a.createdAt);
      return send(res, 200, { ok: true, pdfs: list });
    }
    if (p === '/api/pdf-file' && req.method === 'GET') {
      const id = String(url.searchParams.get('id') || '');
      const pdf = (db.pdfs || []).find(x => String(x.id) === id);
      if (!pdf) return send(res, 404, { error: 'PDF nahi mili' });
      if (pdf.url) { res.writeHead(302, { Location: String(pdf.url) }); res.end(); return; }
      let buf = null;
      if (pdf.tgFileId) buf = await tgDownloadFile(pdf.tgFileId);
      if (!buf && pdf.data) { try { buf = Buffer.from(String(pdf.data), 'base64'); } catch (e) { buf = null; } }
      if (!buf || !buf.length) return send(res, 404, { error: 'PDF file nahi mili' });
      const fname = (String(pdf.title || 'gramwasi').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'gramwasi') + '.pdf';
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': buf.length, 'Content-Disposition': 'inline; filename="' + fname + '"', 'Access-Control-Allow-Origin': '*' });
      res.end(buf);
      return;
    }
    if (p === '/api/banner' && req.method === 'GET') {
      // v3.9: Admin panel se set kiya class banner. Na ho to khali — app local banner dikhata hai.
      const cls = String(url.searchParams.get('class') || 'deled');
      const img = (db.banners && typeof db.banners[cls] === 'string') ? db.banners[cls] : '';
      return send(res, 200, { ok: true, classKey: cls, image: img });
    }
    if (p === '/api/account/delete' && req.method === 'POST') {
      // Play Store policy: user apna account + data khud delete kar sake.
      const me = needAuth(res, req, body, body.username); if (!me) return;
      if ((me.lockUntil || 0) > Date.now()) return send(res, 429, { error: 'Bahut baar galat password dala — 10 minute baad try karo.' });
      if (!checkUserPassword(me, body.password || '')) {
        me.loginFails = (me.loginFails || 0) + 1;
        if (me.loginFails >= 5) { me.lockUntil = Date.now() + 10 * 60 * 1000; me.loginFails = 0; }
        await saveDb();
        return send(res, 401, { error: 'password galat hai' });
      }
      revokeUserTokens(me.username);
      const un = me.username;
      db.users = db.users.filter(u => u.username !== un);
      db.posts = db.posts.filter(x => x.username !== un);
      db.stories = (db.stories || []).filter(x => x.username !== un);
      db.messages = db.messages.filter(m => m.from !== un && m.to !== un);
      db.notifications = (db.notifications || []).filter(n => n.from !== un && n.to !== un);
      db.users.forEach(u => {
        if (Array.isArray(u.followers)) u.followers = u.followers.filter(x => x !== un);
        if (Array.isArray(u.following)) u.following = u.following.filter(x => x !== un);
        if (Array.isArray(u.blockedUsers)) u.blockedUsers = u.blockedUsers.filter(x => x !== un);
        if (Array.isArray(u.acceptedChats)) u.acceptedChats = u.acceptedChats.filter(x => x !== un);
      });
      db.posts.forEach(x => { if (Array.isArray(x.likedBy)) x.likedBy = x.likedBy.filter(v => v !== un); });
      await saveDb();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/chat/send' && req.method === 'POST') {
      const from = needAuth(res, req, body, body.from); if (!from) return;
      if (!userRate(res, from.username, 'chat-send', 60, 60 * 1000)) return;
      const to = byName(body.to);
      const hasText = !!(body.text && String(body.text).trim());
      const hasImg = typeof body.image === 'string' && body.image.indexOf('data:image') === 0;
      const hasAud = typeof body.audio === 'string' && body.audio.indexOf('data:audio') === 0;
      if (!to || (!hasText && !hasImg && !hasAud)) return send(res, 400, { error: 'bad message' });
      // Kisi ek taraf se bhi block hai to message nahi jayega.
      if ((from.blockedUsers || []).indexOf(to.username) >= 0 ||
          (to.blockedUsers || []).indexOf(from.username) >= 0) {
        return send(res, 403, { error: 'blocked' });
      }
      const m = { id: db.seq++, from: from.username, to: to.username, text: hasText ? String(body.text).slice(0, 2000) : (hasImg ? '📷 Photo' : '🎤 Voice message'), at: Date.now(), read: false };
      if (body.enc) m.enc = true; // E2EE payload hai — inbox me kind 'enc' dikhega, text snippet nahi
      if (hasImg) {
        try {
          const b64 = body.image.split(',')[1] || '';
          const buf = Buffer.from(b64, 'base64');
          if (buf.length > 9 * 1024 * 1024) return send(res, 400, { error: 'photo bahut badi hai' });
          const fid = await tgUploadPhoto(buf, '💬 ' + from.username + ' → ' + to.username + ' (chat photo)');
          m.kind = 'image';
          if (fid) m.telegramFileId = fid; else if (buf.length < 5 * 1024 * 1024) m.imageData = body.image;
          else return send(res, 502, { error: 'photo upload fail — dobara try karo' });
        } catch (e) { return send(res, 400, { error: 'photo samajh nahi aayi' }); }
      }
      if (hasAud) {
        try {
          const b64 = body.audio.split(',')[1] || '';
          const buf = Buffer.from(b64, 'base64');
          if (buf.length > 4 * 1024 * 1024) return send(res, 400, { error: 'voice note bahut lamba hai' });
          const am = body.audio.match(/^data:([^;,]+)/); const amime = am ? am[1] : 'audio/webm';
          const aext = amime.indexOf('mp4') >= 0 ? 'm4a' : (amime.indexOf('ogg') >= 0 ? 'ogg' : 'webm');
          const fid = await tgUploadVoice(buf, '💬 ' + from.username + ' → ' + to.username + ' (voice)', aext, amime);
          m.kind = 'voice';
          m.audioDur = Math.max(0, Math.min(600, Number(body.audioDur) || 0));
          if (fid) m.telegramFileId = fid; else if (buf.length < 3 * 1024 * 1024) m.audioData = body.audio;
          else return send(res, 502, { error: 'voice upload fail — dobara try karo' });
        } catch (e) { return send(res, 400, { error: 'voice samajh nahi aaya' }); }
      }
      db.messages.push(m); await saveDb();
      try { await tgMirrorMessage(m); } catch (e) { /* Telegram fail ho to bhi chat send fail nahi hoga */ } // Telegram par backup copy (free storage)
      const mu = chatMediaUrl(m);
      return send(res, 201, { message: mu ? Object.assign({}, m, { mediaUrl: mu }) : m });
    }
    // ===== v1.5: WebRTC call signaling =====
    // Signals db.signals me rehte hain (chat ki tarah db-backed, isliye
    // multiple Edge Function instances par bhi reliable) lekin chat se alag:
    // poll ka payload sirf signals hota hai (poori chat history nahi uthti),
    // 120s TTL par purane signals prune ho jate hain, aur koi signal kabhi
    // chat bubble / Telegram mirror me nahi jata.
    if (p === '/api/call/signal' && req.method === 'POST') {
      const from = needAuth(res, req, body, body.from); if (!from) return;
      const to = byName(body.to);
      if (!to) return send(res, 400, { error: 'from/to galat hai' });
      if (blockedEither(from, to)) return send(res, 403, { error: 'Block hai' });
      let payload = body.payload;
      if (typeof payload === 'string') { try { payload = JSON.parse(payload); } catch (e) { return send(res, 400, { error: 'payload JSON nahi hai' }); } }
      if (!payload || typeof payload !== 'object' || !payload.t || !payload.callid) {
        return send(res, 400, { error: 'payload me t aur callid chahiye' });
      }
      if (JSON.stringify(payload).length > 12000) return send(res, 413, { error: 'payload bahut bada hai' });
      if (!Array.isArray(db.signals)) db.signals = [];
      const cutS = Date.now() - 120000;
      db.signals = db.signals.filter(x => x && typeof x.at === 'number' && x.at >= cutS);
      const sig = { id: db.seq++, from: from.username, to: to.username, payload, at: Date.now() };
      db.signals.push(sig);
      if (db.signals.length > 200) db.signals = db.signals.slice(-200);
      await saveDb();
      return send(res, 201, { ok: true, signal: sig });
    }
    if (p === '/api/call/signals' && req.method === 'GET') {
      const meU = needAuth(res, req, {}, url.searchParams.get('user')); if (!meU) return;
      const me = meU.username;
      const other = String(url.searchParams.get('with') || '').toLowerCase().trim();
      const since = Number(url.searchParams.get('since') || 0) || 0;
      if (!Array.isArray(db.signals)) db.signals = [];
      const cutS = Date.now() - 120000;
      const list = db.signals.filter(x => x && typeof x.at === 'number' && x.at >= cutS && x.id > since &&
        (other ? ((x.from === me && x.to === other) || (x.from === other && x.to === me)) : x.to === me));
      return send(res, 200, { ok: true, signals: list });
    }
    // Test result: rank SAB baccho ke best scores se gina jata hai
    // (leaderboard). Rank 1 par 3 din ka Blue Tick (testTickUntil).
    if (p === '/api/test-result' && req.method === 'POST') {
      const u = needAuth(res, req, body, body.username); if (!u) return;
      if (!userRate(res, u.username, 'test-result', 30, 10 * 60 * 1000)) return;
      // v4.3.2: score SERVER ginता hai (app ke bheje score par bharosa nahi) —
      // app har sawal ke jawab bhejta hai, server apne answer-key se milata hai.
      const test = String(body.test || '').slice(0, 60) || 'Test';
      if (badKey(test)) return send(res, 400, { error: 'test galat hai' });
      const answers = Array.isArray(body.answers) ? body.answers.slice(0, 500) : null;
      if (!answers || !answers.length) return send(res, 400, { error: 'Jawab nahi mile — app update karke phir test do' });
      let score = 0;
      const total = answers.length;
      for (const a of answers) {
        if (!a || typeof a !== 'object') continue;
        const bank = gwBankAns(a.q, a.o);
        if (bank >= 0 && Number(a.sel) === bank) score++;
      }
      const pct = total ? Math.round(score * 100 / total) : 0;
      if (!db.testBest || typeof db.testBest !== 'object') db.testBest = {};
      if (!db.testBest[test]) db.testBest[test] = {};
      const prevBest = db.testBest[test][u.username];
      if (!prevBest || pct > prevBest.pct || (pct === prevBest.pct && score > prevBest.score)) {
        db.testBest[test][u.username] = { score, total, pct, at: Date.now() };
      }
      const rk = rankOfStudent(test, u.username);
      if (!Array.isArray(db.testResults)) db.testResults = [];
      db.testResults.push({ username: u.username, test, score, total, pct, rank: rk.rank, at: Date.now() });
      if (db.testResults.length > 3000) db.testResults = db.testResults.slice(-3000);
      if (rk.rank === 1) u.testTickUntil = Date.now() + 3 * 86400000;
      await saveDb();
      return send(res, 200, { ok: true, score, total, pct, rank: rk.rank, totalStudents: rk.totalStudents, top3: rk.top3, blueTickUntil: u.testTickUntil || 0 });
    }
    // Admin endpoints
    // ===== Admin Panel login endpoints (guard se pehle) =====
    if (p === '/api/admin/auth-status' && req.method === 'GET') {
      return send(res, 200, { ok: true, hasPassword: !!db.adminPassHash, tokenValid: adminTokenValid(req.headers['x-admin-token']), id: adminId() });
    }
    if (p === '/api/admin/login' && req.method === 'POST') {
      const id = String(body.id || '').trim().toLowerCase();
      const pw = String(body.password || '');
      if (!db.adminPassHash) return send(res, 400, { ok: false, error: 'password_set_nahi', needSet: true });
      const fails = db.adminLoginFails || { count: 0, until: 0 };
      if (fails.until > Date.now()) return send(res, 429, { ok: false, error: 'Bahut galat koshish — 10 minute baad try karo' });
      if (!adminIdOk(id) || !checkAdminPassword(pw)) {
        fails.count = (fails.count || 0) + 1;
        if (fails.count >= 5) { fails.until = Date.now() + 10 * 60 * 1000; fails.count = 0; }
        db.adminLoginFails = fails; await saveDb();
        return send(res, 401, { ok: false, error: 'Galat Admin ID ya password' });
      }
      db.adminLoginFails = { count: 0, until: 0 };
      if (!pwIsStrong(db.adminPassHash)) setAdminPassword(pw); // purana hash majboot kar do
      const token = issueAdminToken();
      await saveDb();
      return send(res, 200, { ok: true, token, id: adminId() });
    }
    if (p === '/api/admin/set-password' && req.method === 'POST') {
      // Suraksha: setup sirf sahi ADMIN_KEY ke saath, aur password set hote hi
      // ye rasta hamesha ke liye band (sirf change-password chalega).
      if (db.adminPassHash) return send(res, 403, { ok: false, error: 'Admin password pehle se set hai — setup band hai, login karo' });
      if (!adminKeyOk(req)) return send(res, 403, { ok: false, error: 'Setup Key galat hai' });
      const id = String(body.id || '').trim().toLowerCase() || ADMIN_DEFAULT_ID;
      const pw = String(body.password || '');
      if (!/^[a-z0-9._-]{3,30}$/.test(id)) return send(res, 400, { ok: false, error: 'Admin ID 3-30 akshar ki rakho (a-z, 0-9, . _ -)' });
      if (pw.length < 6) return send(res, 400, { ok: false, error: 'Password kam se kam 6 akshar ka rakho' });
      db.adminId = id;
      setAdminPassword(pw);
      db.adminLoginFails = { count: 0, until: 0 };
      const token = issueAdminToken();
      await saveDb();
      return send(res, 200, { ok: true, token, id: adminId() });
    }
    if (p === '/api/admin/change-password' && req.method === 'POST') {
      const tok = body.token || req.headers['x-admin-token'];
      if (!adminTokenValid(tok) && !adminKeyOk(req)) return send(res, 401, { ok: false, error: 'Pehle login karo' });
      if (!checkAdminPassword(body.oldPassword)) return send(res, 401, { ok: false, error: 'Purana password galat hai' });
      const npw = String(body.newPassword || '');
      if (npw.length < 6) return send(res, 400, { ok: false, error: 'Naya password kam se kam 6 akshar ka rakho' });
      setAdminPassword(npw);
      // current token rakho (hash wali key par), baaki sab band
      const keep = {};
      if (tok && db.adminTokens) {
        const cur = db.adminTokens[adminTokenKey(tok)] || db.adminTokens[tok];
        if (cur) keep[adminTokenKey(tok)] = cur;
      }
      db.adminTokens = keep;
      await saveDb();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/admin/logout' && req.method === 'POST') {
      const tok = body.token || req.headers['x-admin-token'];
      if (tok && db.adminTokens) { delete db.adminTokens[tok]; delete db.adminTokens[adminTokenKey(tok)]; await saveDb(); }
      return send(res, 200, { ok: true });
    }
    if (p.startsWith('/api/admin/')) {
      if (!isAdmin) return send(res, 401, { error: 'admin key chahiye' });
      if (p === '/api/admin/stats' && req.method === 'GET') {
        const storyCutoff = Date.now() - 24 * 60 * 60 * 1000;
        return send(res, 200, { users: db.users.length, posts: db.posts.length,
          messages: db.messages.length,
          likes: db.posts.reduce((a, x) => a + postLikesCount(x), 0),
          stories: (db.stories || []).filter(s => s && typeof s.at === 'number' && s.at > storyCutoff).length,
          pendingSignups: Object.keys(db.pending || {}).length });
      }
      if (p === '/api/admin/users' && req.method === 'GET') {
        // Rich user list admin panel ke liye — passwordHash kabhi nahi jata
        // (sirf hash store hota hai, dekhna mumkin hi nahi by design).
        return send(res, 200, { ok: true, users: db.users.map(adminUser) });
      }
      if (p === '/api/admin/reset-password' && req.method === 'POST') {
        // Password DIKHAYA nahi ja sakta (sirf hash hai) — admin ka sahi
        // tareeka yahi hai: user ke liye naya password SET kar do.
        const u = byName(body.username);
        if (!u) return send(res, 404, { error: 'user nahi mila' });
        if (typeof body.newPassword !== 'string' || body.newPassword.length < 6) {
          return send(res, 400, { error: 'newPassword kam se kam 6 character ka chahiye' });
        }
        setUserPassword(u, body.newPassword);
        revokeUserTokens(u.username);
        u.loginFails = 0; u.lockUntil = 0;
        await saveDb();
        return send(res, 200, { ok: true });
      }
      if (p === '/api/admin/delete-user' && req.method === 'POST') {
        // User ko pura hata do: uske posts, stories, bheje/paaye message,
        // aur dusro ki followers/following lists se uska naam bhi.
        const u = byName(body.username);
        if (!u) return send(res, 404, { error: 'user nahi mila' });
        const un = u.username;
        revokeUserTokens(un);
        db.users = db.users.filter(x => x.username !== un);
        db.posts = db.posts.filter(x => x.username !== un);
        db.stories = (db.stories || []).filter(x => x.username !== un);
        db.messages = db.messages.filter(x => x.from !== un && x.to !== un);
        db.users.forEach(x => {
          if (Array.isArray(x.followers)) x.followers = x.followers.filter(n => n !== un);
          if (Array.isArray(x.following)) x.following = x.following.filter(n => n !== un);
        });
        await saveDb();
        return send(res, 200, { ok: true });
      }
      if (p === '/api/admin/delete-post' && req.method === 'POST') {
        const idx = db.posts.findIndex(x => x.id === Number(body.postId));
        if (idx < 0) return send(res, 404, { error: 'post nahi mila' });
        db.posts.splice(idx, 1);
        await saveDb();
        return send(res, 200, { ok: true });
      }
      if (p === '/api/admin/reports' && req.method === 'GET') {
        const reps = (db.reports || []).slice().reverse().map(r => {
          const post = db.posts.find(x => String(x.id) === String(r.postId));
          return { id: r.id, postId: r.postId, postUser: r.postUser, by: r.by, reason: r.reason, at: r.at,
            postImage: post ? (post.image || '') : '', postCaption: post ? (post.caption || '') : '', postGone: !post };
        });
        return send(res, 200, { ok: true, reports: reps });
      }
      if (p === '/api/admin/dismiss-report' && req.method === 'POST') {
        db.reports = (db.reports || []).filter(r => r.id !== Number(body.reportId));
        await saveDb();
        return send(res, 200, { ok: true });
      }
      if (p === '/api/admin/verify' && req.method === 'POST') {
        const u = byName(body.username);
        if (!u) return send(res, 404, { error: 'user nahi mila' });
        u.verified = !!body.verified; await saveDb();
        return send(res, 200, { user: pub(u) });
      }
      if (p === '/api/admin/block' && req.method === 'POST') {
        const u = byName(body.username);
        if (!u) return send(res, 404, { error: 'user nahi mila' });
        u.blocked = !!body.blocked;
        if (u.blocked) revokeUserTokens(u.username);
        await saveDb();
        return send(res, 200, { user: pub(u) });
      }
      if (p === '/api/admin/test-results' && req.method === 'GET') {
        return send(res, 200, { ok: true,
          results: (db.testResults || []).slice().reverse().slice(0, 500),
          tests: Object.keys(db.testBest || {}),
          ticks: db.users.map(u => ({ username: u.username, name: u.name || u.username, phone: u.phone || '', email: u.email || '', testTickUntil: typeof u.testTickUntil === 'number' ? u.testTickUntil : 0 })) });
      }
      if (p === '/api/admin/live-test/create' && req.method === 'POST') {
        const questions = normalizeLiveQuestions(body.questions);
        const startsAt = Number(body.startsAt), endsAt = Number(body.endsAt);
        if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || endsAt <= startsAt) return send(res, 400, { error: 'Shuru aur khatam ka time sahi dalo (khatam, shuru ke baad hona chahiye)' });
        if (!questions.length) return send(res, 400, { error: 'Kam se kam 1 sahi sawal chahiye (4 option + sahi jawab)' });
        if (!Array.isArray(db.liveTests)) db.liveTests = [];
        const t = { id: 'lt' + (++db.seq), classKey: liveClsOf(body.classKey || body.cls),
          title: (typeof body.title === 'string' && body.title.trim()) ? body.title.trim().slice(0, 80) : 'Live Test',
          prizes: normalizePrizes(body.prizes || { first: body.prize1, second: body.prize2, third: body.prize3 }),
          startsAt, endsAt, questions, createdAt: Date.now() };
        db.liveTests.push(t);
        await saveDb();
        return send(res, 201, { ok: true, liveTest: { id: t.id, classKey: t.classKey, title: t.title, prizes: t.prizes, startsAt: t.startsAt, endsAt: t.endsAt, questionCount: t.questions.length } });
      }
      if (p === '/api/admin/live-tests' && req.method === 'GET') {
        const now = Date.now();
        const tests = (db.liveTests || []).slice().sort((a, b) => b.startsAt - a.startsAt).map(t => ({
          id: t.id, classKey: t.classKey, title: t.title, prizes: t.prizes, startsAt: t.startsAt, endsAt: t.endsAt,
          state: liveStateOf(t, now), questionCount: t.questions.length, createdAt: t.createdAt,
          rankers: liveRankList(t.id).map(r => { const u = byName(r.username); const tier = liveTickTierFor(r); return { rank: r.rank, username: r.username, name: r.name, phone: r.phone, email: r.email, score: r.score, total: r.total, pct: r.total ? Math.round(r.score * 100 / r.total) : 0, at: r.at, prize: prizeForRank(t.prizes, r.rank), tier, liveTick: (u && u.liveTick && u.liveTick.until > now) ? { tier: u.liveTick.tier, until: u.liveTick.until } : null, blueTick: !!(u && u.testTickUntil && u.testTickUntil > now) }; })
        }));
        return send(res, 200, { ok: true, tests });
      }
      if (p === '/api/admin/live-test/delete' && req.method === 'POST') {
        const id = String(body.id || '');
        const before = (db.liveTests || []).length;
        db.liveTests = (db.liveTests || []).filter(t => String(t.id) !== id);
        if (db.liveTests.length === before) return send(res, 404, { error: 'Live Test nahi mila' });
        if (db.liveResults) delete db.liveResults[id];
        await saveDb();
        return send(res, 200, { ok: true });
      }
      if (p === '/api/admin/test-tick' && req.method === 'POST') {
        const u = byName(body.username);
        if (!u) return send(res, 404, { error: 'user nahi mila' });
        const days = Number(body.days);
        if (Number.isFinite(days) && days > 0) u.testTickUntil = Date.now() + Math.round(days) * 86400000;
        else u.testTickUntil = 0;
        await saveDb();
        return send(res, 200, { ok: true, blueTickUntil: u.testTickUntil || 0 });
      }
      // v3.9: Permanent Blue Tick — admin panel se do/hatao (glow wala neela tick)
      if (p === '/api/admin/permanent-tick' && req.method === 'POST') {
        const u = byName(body.username);
        if (!u) return send(res, 404, { error: 'user nahi mila' });
        u.permanentTick = !!body.grant;
        await saveDb();
        return send(res, 200, { ok: true, username: u.username, permanentTick: !!u.permanentTick });
      }
      if (p === '/api/admin/permanent-ticks' && req.method === 'GET') {
        return send(res, 200, { ok: true, users: db.users.filter(u => u.permanentTick).map(u => ({ username: u.username, name: u.name || u.username, phone: u.phone || '', email: u.email || '' })) });
      }
      // v3.9: Class banner admin panel se badlo (base64 JPEG ~300KB ya https URL)
      if (p === '/api/admin/banner' && req.method === 'POST') {
        const cls = String(body.classKey || '');
        if (['deled', 'class10', 'class12'].indexOf(cls) < 0) return send(res, 400, { error: 'class galat hai (deled/class10/class12)' });
        const img = String(body.image || '');
        const isData = img.indexOf('data:image/') === 0;
        const isUrl = /^https:\/\//.test(img);
        if (!isData && !isUrl) return send(res, 400, { error: 'image chahiye (photo upload ya https URL)' });
        if (img.length > 600000) return send(res, 400, { error: 'image bahut badi hai — chhoti photo dalo (~300KB tak)' });
        if (!db.banners || typeof db.banners !== 'object' || Array.isArray(db.banners)) db.banners = {};
        db.banners[cls] = img;
        await saveDb();
        return send(res, 200, { ok: true, classKey: cls });
      }
      if (p === '/api/admin/banner/clear' && req.method === 'POST') {
        const cls = String(body.classKey || '');
        if (['deled', 'class10', 'class12'].indexOf(cls) < 0) return send(res, 400, { error: 'class galat hai (deled/class10/class12)' });
        if (db.banners) delete db.banners[cls];
        await saveDb();
        return send(res, 200, { ok: true, classKey: cls });
      }
      // v4.2: PDF Folder — admin PDF jodo (file upload ya https link), hatao
      if (p === '/api/admin/pdf' && req.method === 'POST') {
        const title = String(body.title || '').trim().slice(0, 120);
        if (!title) return send(res, 400, { error: 'PDF ka naam (title) chahiye' });
        if (!Array.isArray(db.pdfs)) db.pdfs = [];
        const rec = { id: String(db.seq++), title, createdAt: Date.now(), size: 0 };
        const link = String(body.url || '').trim();
        const data = String(body.data || '');
        if (link) {
          if (!/^https:\/\//.test(link)) return send(res, 400, { error: 'link https:// se shuru hona chahiye' });
          rec.url = link;
        } else if (data) {
          const b64 = data.indexOf(',') >= 0 ? data.split(',')[1] : data;
          let buf = null;
          try { buf = Buffer.from(b64, 'base64'); } catch (e) { buf = null; }
          if (!buf || buf.length < 5 || buf.slice(0, 4).toString() !== '%PDF') return send(res, 400, { error: 'ye PDF file nahi lagti — sahi PDF chuno' });
          if (buf.length > 5 * 1024 * 1024) return send(res, 400, { error: 'PDF 5MB se badi hai — chhoti PDF dalo ya link se dalo' });
          rec.size = buf.length;
          const fid = await tgUploadDocument(buf, String(body.filename || (title + '.pdf')), '📂 GramWasi PDF: ' + title);
          if (fid) rec.tgFileId = fid;
          else if (buf.length <= 1400000) rec.data = b64;
          else return send(res, 400, { error: 'PDF save nahi ho payi — chhoti PDF (1.4MB tak) try karo ya link se dalo' });
        } else {
          return send(res, 400, { error: 'PDF file chuno ya https link dalo' });
        }
        db.pdfs.push(rec);
        await saveDb();
        return send(res, 200, { ok: true, id: rec.id, title: rec.title });
      }
      if (p === '/api/admin/pdf/delete' && req.method === 'POST') {
        const id = String(body.id || '');
        const before = (db.pdfs || []).length;
        db.pdfs = (db.pdfs || []).filter(x => String(x.id) !== id);
        if (db.pdfs.length === before) return send(res, 404, { error: 'PDF nahi mili' });
        await saveDb();
        return send(res, 200, { ok: true });
      }
    }
    send(res, 404, { error: 'route nahi mila' });
  } catch (e) {
    console.error('[gw] 500:', e && e.stack || e);
    send(res, 500, { error: 'Server me kuch gadbad ho gayi — thodi der baad try karo' });
  }
}

const server = http.createServer(handleRequest);


// ===== Fetch adapter: Supabase Edge Function <-> Node-style handleRequest ====
// ============================================================================
// server.js ka res sirf do method use karta hai: writeHead(code, headers)
// aur end([data]) — FakeRes bilkul wahi deta hai (plus completion promise).
// req par: method, url, headers (lowercase object), on('data'/'end'), destroy.

class __GwFakeReq extends __gwEventEmitter {
  constructor(method, url, headers, bodyBuf) {
    super();
    this.method = method;
    this.url = url;
    this.headers = headers;
    this.__bodyBuf = bodyBuf;
    this.__bodySent = false;
  }
  on(event, cb) {
    super.on(event, cb);
    // readBody pehle 'data' phir 'end' listener lagata hai — dono lag jane ke
    // baad (microtask me) buffered body ek chunk me bhej do, phir 'end'.
    if (event === "data" && !this.__bodySent) {
      this.__bodySent = true;
      queueMicrotask(() => {
        if (this.__bodyBuf && this.__bodyBuf.length) {
          this.emit("data", __gwBuffer.from(this.__bodyBuf));
        }
        this.emit("end");
      });
    }
    return this;
  }
  destroy() { /* adapter me socket nahi hota — no-op */ }
}

class __GwFakeRes {
  constructor() {
    this.statusCode = 200;
    this.headers = {};
    this.chunks = [];
    this.finished = new Promise((resolve) => { this.__resolveFinished = resolve; });
  }
  writeHead(code, headers) {
    this.statusCode = code;
    if (headers) {
      for (const k of Object.keys(headers)) this.headers[k] = headers[k];
    }
    return this;
  }
  end(data) {
    if (data !== undefined && data !== null) this.chunks.push(data);
    this.__resolveFinished();
  }
  bodyBytes() {
    const parts = this.chunks.map((c) => {
      if (typeof c === "string") return new TextEncoder().encode(c);
      if (c instanceof Uint8Array) return c;
      return new TextEncoder().encode(String(c));
    });
    const total = parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
  }
}

// "/functions/v1/<fn-name>" prefix hatao — bacha hua path /api/... ya
// /health hona chahiye. Agar path pehle se /api ya /health se shuru hai
// (local test), use waisa hi rakho.
// Supabase kabhi path "/api/health" jaisa deta hai (function name "api"
// retained) — server health sirf "/" aur "/health" par register karta
// hai, isliye sirf in do exact paths ko map karo; baaki /api/* asli
// routes hain, unhe mat chhuo.
function __gwStripPrefix(pathname) {
  const m = pathname.match(/^\/functions\/v1\/[^/]+(\/.*)?$/);
  let p = m ? (m[1] || "/") : pathname;
  // Production me Supabase gateway function-naam path me rakhta hai, aur app ka
  // base URL bhi /api par khatm hota hai — isliye requests /api/api/<route> bankar
  // aate hain. Doubled prefix ko ek baar collapse karo (zyada se zyada 2 baar).
  for (let i = 0; i < 2; i++) {
    if (p === "/api/api") { p = "/api"; break; }
    if (p.startsWith("/api/api/")) { p = "/api/" + p.slice("/api/api/".length); continue; }
    break;
  }
  if (p === "/api/health") return "/health";
  if (p === "/api" || p === "/api/") return "/";
  return p;
}

async function __gwServeFetch(request) {
  const u = new URL(request.url);
  const path = __gwStripPrefix(u.pathname);
  const headers = {};
  request.headers.forEach((v, k) => { headers[String(k).toLowerCase()] = v; });
  const bodyBuf = new Uint8Array(await request.arrayBuffer());
  const req = new __GwFakeReq(request.method, path + u.search, headers, bodyBuf);
  const res = new __GwFakeRes();
  try {
    await handleRequest(req, res);
  } catch (e) {
    // handleRequest khud try/catch karke 500 bhejta hai; ye sirf aakhri jaal hai.
    if (!res.chunks.length) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String((e && e.message) || e) }));
    }
  }
  await res.finished;
  return new Response(res.bodyBytes(), { status: res.statusCode, headers: res.headers });
}

Deno.serve(__gwServeFetch);
export default __gwServeFetch;
