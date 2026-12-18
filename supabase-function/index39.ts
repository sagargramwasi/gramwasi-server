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
  for (const __gwK of ["SUPABASE_URL", "SUPABASE_ANON_KEY", "ADMIN_KEY", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "SMTP_URL", "RESEND_API_KEY", "BREVO_API_KEY", "MAIL_FROM", "MAIL_FROM_EMAIL", "FAST2SMS_API_KEY", "FAST2SMS_SENDER_ID", "FAST2SMS_TEMPLATE_ID"]) {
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
// Admin API key: header x-admin-key: gramwasi-admin-123 (change before real use)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const PORT = process.env.PORT || 8080;
const ADMIN_KEY = process.env.ADMIN_KEY || 'gramwasi-admin-123';
const ADMIN_ID = 'sagar'; // Admin Panel login ID (password Sagar pehli baar khud set karega)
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
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY || '';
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
    passwordHash: hash('demo123'), verified: !!verified, blocked: false,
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
  const out = { users: [], posts: [], messages: [], stories: [], notifications: [], reports: [], signals: [], ytLikes: {}, testResults: [], testBest: {}, tgPhones: {}, otps: {}, otpsEmail: {}, pendingLinks: {}, phoneTokens: {}, emailTokens: {}, liveTests: [], liveResults: {}, seq: 1 };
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
    // v3.8: Scheduled Live Tests (prize wale) + results
    if (Array.isArray(d.liveTests)) out.liveTests = d.liveTests;
    if (plainObj(d.liveResults)) out.liveResults = d.liveResults;
    // v3.8: Admin Panel ID+password login (hash + session tokens)
    if (typeof d.adminPassHash === 'string' && d.adminPassHash) out.adminPassHash = d.adminPassHash;
    if (typeof d.adminSalt === 'string' && d.adminSalt) out.adminSalt = d.adminSalt;
    if (plainObj(d.adminTokens)) out.adminTokens = d.adminTokens;
    if (plainObj(d.adminLoginFails)) out.adminLoginFails = d.adminLoginFails;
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
function otpHash(phone, code) { return hash('otp:' + phone + ':' + code); }
function emailOtpHash(email, code) { return hash('eotp:' + email + ':' + code); }
// v3.8: OTP ab 4 ank ka hai (email / Telegram / SMS — sab par).
// 4-digit kamzor hota hai, isliye sakhti: 5 min expiry, 3 galat par OTP
// invalid + 60 sec tak naya OTP nahi, aur 10 minute me max 3 OTP.
function makeOtpRec(store, key, hashFn) {
  const code = String(Math.floor(1000 + Math.random() * 9000));
  const prev = store[key] || {};
  const now = Date.now();
  const win = (now - (prev.winStart || 0) < 10 * 60 * 1000) ? prev : { winStart: now, count: 0 };
  store[key] = { hash: hashFn(key, code), exp: now + 5 * 60 * 1000, tries: 0, sentAt: now, count: (win.count || 0) + 1, winStart: win.winStart || now, cooldownUntil: prev.cooldownUntil || 0 };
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
  if (hashFn(key, code) !== o.hash) {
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
  return { user: pub(u),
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
  if (review) out.review = review;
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
// ===== Admin Panel login (ID + password) =====
function adminHashPw(pw, salt) { return crypto.createHash('sha256').update(salt + ':' + pw).digest('hex'); }
function adminTokenValid(tok) {
  if (!tok || typeof tok !== 'string') return false;
  const t = (db.adminTokens || {})[tok];
  return !!(t && t.exp > Date.now());
}
function pruneAdminTokens() {
  db.adminTokens = db.adminTokens || {};
  const now = Date.now();
  for (const k of Object.keys(db.adminTokens)) if (!db.adminTokens[k] || db.adminTokens[k].exp <= now) delete db.adminTokens[k];
}
function issueAdminToken() {
  pruneAdminTokens();
  const tok = crypto.randomBytes(24).toString('hex');
  db.adminTokens[tok] = { exp: Date.now() + 7 * 24 * 3600 * 1000, at: Date.now() };
  return tok;
}
function setAdminPassword(pw) {
  db.adminSalt = crypto.randomBytes(12).toString('hex');
  db.adminPassHash = adminHashPw(pw, db.adminSalt);
}
function checkAdminPassword(pw) {
  if (!db.adminPassHash || !db.adminSalt) return false;
  const h = adminHashPw(String(pw || ''), db.adminSalt);
  try { return crypto.timingSafeEqual(Buffer.from(h), Buffer.from(db.adminPassHash)); } catch (e) { return h === db.adminPassHash; }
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
function pub(u) {
  if (!u) return null;
  return { id: u.id, username: u.username, name: u.name, bio: u.bio, avatar: avatarOut(u),
    email: u.email || '', emailVerified: !!u.emailVerified,
    publicKey: u.publicKey || null,
    verified: u.verified, blocked: u.blocked,
    lastSeen: typeof u.lastSeen === 'number' ? u.lastSeen : 0,
    crownUntil: typeof u.crownUntil === 'number' ? u.crownUntil : 0,
    testTickUntil: typeof u.testTickUntil === 'number' ? u.testTickUntil : 0,
    liveTick: (u.liveTick && typeof u.liveTick === 'object' && u.liveTick.until > Date.now()) ? { tier: u.liveTick.tier, until: u.liveTick.until, liveId: u.liveTick.liveId || '' } : null,
    note: (u.note && (Date.now() - (u.noteAt || 0)) < 24 * 3600 * 1000) ? u.note : '',
    noteAt: typeof u.noteAt === 'number' ? u.noteAt : 0,
    ownerPower: isOwnerUser(u),
    followers: (u.followers || []).length, following: (u.following || []).length,
    followerList: u.followers || [], followingList: u.following || [] };
}
function byName(name) { return db.users.find(u => u.username === String(name || '').toLowerCase()); }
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
    swap(u.followers); swap(u.following); swap(u.acceptedChats); swap(u.blockedUsers);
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
}
// Admin ke liye rich user record. passwordHash KABHI nahi jata, aur E2EE
// publicKey ki value bhi nahi — sirf hasKey boolean (key set hai ya nahi).
function adminUser(u) {
  return { username: u.username, name: u.name, bio: u.bio || '', avatar: u.avatar,
    phone: u.phone || '',
    email: u.email || '', emailVerified: !!u.emailVerified,
    verified: !!u.verified, blocked: !!u.blocked, ownerPower: isOwnerUser(u),
    testTickUntil: typeof u.testTickUntil === 'number' ? u.testTickUntil : 0,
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
    'Access-Control-Allow-Headers': 'Content-Type, x-admin-key, x-admin-token',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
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
    let d = '';
    req.on('data', c => { d += c; if (d.length > 2e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch (e) { resolve({}); } });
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
      res.writeHead(200, { 'Content-Type': mm[1] || 'image/jpeg', 'Content-Length': buf.length, 'Cache-Control': cc });
      res.end(buf); return;
    }
    // Apni hi avatar URL save ho gayi ho (purana client bug) to redirect
    // loop rokne ke liye fallback photo do.
    if (av.indexOf('/api/avatar') >= 0) { res.writeHead(302, { Location: 'https://picsum.photos/seed/' + encodeURIComponent(un) + '/200/200' }); res.end(); return; }
    res.writeHead(302, { Location: av }); res.end(); return;
  }
  if (p === '/api/media' && req.method === 'GET') {
    // Telegram par stored photo ko wapas dikhana: /api/media?postId=<id>
    const wantId = url.searchParams.get('postId');
    const msgId = url.searchParams.get('msgId');
    if (msgId) {
      const mm = (db.messages || []).find(x => String(x.id) === String(msgId));
      if (mm && mm.telegramFileId && TG_ON) {
        const j = await tgCall('getFile', { file_id: mm.telegramFileId });
        const fp = j && j.result && j.result.file_path;
        if (fp) { res.writeHead(302, { Location: 'https://api.telegram.org/file/bot' + TG_TOKEN + '/' + fp }); res.end(); return; }
      }
      // Telegram upload fail hua tha to message me fallback data-URL pada hai —
      // wahi serve karo, warna voice/photo hamesha ke liye atak jata tha.
      const mdu = mm && (mm.imageData || mm.audioData);
      if (mdu) {
        const mt = mdu.match(/^data:([^;,]+)/);
        const mbuf = Buffer.from(mdu.split(',')[1] || '', 'base64');
        res.writeHead(200, { 'Content-Type': mt ? mt[1] : 'application/octet-stream', 'Content-Length': mbuf.length, 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*' });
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
        res.writeHead(200, { 'Content-Type': mt ? mt[1] : 'application/octet-stream', 'Content-Length': dbuf.length, 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*' });
        res.end(dbuf); return;
      }
    }
    if (post.image) { res.writeHead(302, { Location: post.image }); res.end(); return; }
    if (post.telegramFileId && TG_ON) {
      const j = await tgCall('getFile', { file_id: post.telegramFileId });
      const fp = j && j.result && j.result.file_path;
      if (fp) { res.writeHead(302, { Location: 'https://api.telegram.org/file/bot' + TG_TOKEN + '/' + fp }); res.end(); return; }
    }
    send(res, 404, { error: 'media nahi mila' }); return;
  }
  if (p === '/api/telegram/discover' && req.method === 'GET') {
    // Bot ko channel me add karke channel me ek message bhejo, fir ye kholo —
    // chat id dikh jayegi jo TELEGRAM_CHAT_ID me dalni hai. (Admin only)
    if (req.headers['x-admin-key'] !== ADMIN_KEY && !adminTokenValid(req.headers['x-admin-token'])) { send(res, 401, { error: 'admin key chahiye' }); return; }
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
  // Har POST handler se pehle DB fresh kar lo (upar refreshBeforeMutation
  // dekho) — mutation kabhi purane snapshot par nahi chalna chahiye.
  if (req.method === 'POST') await refreshBeforeMutation();
  const isAdmin = req.headers['x-admin-key'] === ADMIN_KEY || adminTokenValid(req.headers['x-admin-token']);

  try {
    if (p === '/api/signup' && req.method === 'POST') {
      // PENDING signup: account abhi NAHI banta. Sirf ek pending entry banti hai
      // aur code Gmail par jata hai. Sahi code dalne par hi account create hoga.
      const username = String(body.username || '').toLowerCase().trim();
      const email = String(body.email || '').toLowerCase().trim();
      if (!username || !body.password) return send(res, 400, { error: 'username aur password chahiye' });
      if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return send(res, 400, { error: 'sahi Gmail/email dalo' });
      if (byName(username)) return send(res, 409, { error: 'username pehle se liya gaya hai, dusra chuno' });
      // Pending signup bhi username ko hold karta hai: kisi AUR email wale ka
      // pending hai to ye username nahi mil sakta. Wahi email ho to allow —
      // pending overwrite hokar naya code jayega (resend jaisa).
      db.pending = db.pending || {};
      const heldPend = db.pending[username];
      if (heldPend && heldPend.email !== email) return send(res, 409, { error: 'username pehle se liya gaya hai, dusra chuno' });
      if (db.users.some(x => x.email === email)) return send(res, 409, { error: 'is email se pehle hi account hai' });
      const code = String(Math.floor(1000 + Math.random() * 9000));
      db.pending = db.pending || {};
      db.pending[username] = { username, name: body.name || username, email,
        passwordHash: hash(body.password), code, codeAt: Date.now() };
      await saveDb();
      const sent = await sendMail(email, 'GramWasi verification code',
        'Namaste!\n\nTumhara GramWasi verification code hai: ' + code + '\n\nYe code 15 minute tak valid hai. Sahi code dalne par hi tumhara account banega.\n\n— GramWasi team');
      if (!MAIL_CONFIGURED) console.log('[DEMO MAIL] ' + email + ' ka verification code: ' + code);
      const out = { needVerify: true, pending: true, mailSent: sent };
      if (!MAIL_CONFIGURED) out.devCode = code; // demo mode only; mail service judne par code sirf Gmail par jayega
      return send(res, 201, out);
    }
    if (p === '/api/resend-code' && req.method === 'POST') {
      const username = String(body.username || '').toLowerCase().trim();
      db.pending = db.pending || {};
      const pend = db.pending[username];
      if (!pend) return send(res, 404, { error: 'pending signup nahi mila, pehle signup karo' });
      pend.code = String(Math.floor(1000 + Math.random() * 9000));
      pend.codeAt = Date.now(); await saveDb();
      const sent = await sendMail(pend.email, 'GramWasi verification code',
        'Tumhara naya GramWasi verification code hai: ' + pend.code + '\nYe code 15 minute tak valid hai.');
      const out = { needVerify: true, mailSent: sent };
      if (!MAIL_CONFIGURED) out.devCode = pend.code;
      return send(res, 200, out);
    }
    if (p === '/api/verify-email' && req.method === 'POST') {
      // Sahi code = tab account BANTA hai. Galat code par kuch nahi banta.
      // Username pehle se kisi verified user ka hai to bina saboot ke success
      // NAHI milta — sirf wahi banda dobara verify ho sakta hai jiska pending
      // email usi account ke email se match kare AUR code sahi ho.
      const username = String(body.username || '').toLowerCase().trim();
      db.pending = db.pending || {};
      const pend = db.pending[username];
      const existing = byName(username);
      if (existing && existing.emailVerified) {
        if (pend && String(body.code || '') === pend.code && pend.email === existing.email) {
          delete db.pending[username]; await saveDb();
          return send(res, 200, { user: pub(existing), already: true });
        }
        // Dusre email wala pending is username par kabza nahi rakh sakta — hata do.
        if (pend && pend.email !== existing.email) { delete db.pending[username]; await saveDb(); }
        return send(res, 409, { error: 'ye username pehle se liya gaya hai — login karo ya dusra username chuno' });
      }
      if (!pend) return send(res, 404, { error: 'pehle signup karke code lo' });
      if (String(body.code || '') !== pend.code) return send(res, 400, { error: 'galat code — account nahi bana' });
      if (Date.now() - (pend.codeAt || 0) > 15 * 60 * 1000) { delete db.pending[username]; await saveDb(); return send(res, 400, { error: 'code expire ho gaya, dobara signup karo' }); }
      // Aakhri safety check, account bante hi pehle: is username ka user pehle
      // se maujood hai to DOOSRA account kabhi nahi banna chahiye.
      if (byName(username)) return send(res, 409, { error: 'ye username pehle se liya gaya hai — login karo ya dusra username chuno' });
      const u = { id: db.seq++, username, name: pend.name, bio: '', email: pend.email,
        emailVerified: true,
        avatar: 'https://picsum.photos/seed/' + username + '/150/150',
        passwordHash: pend.passwordHash, verified: false, blocked: false,
        followers: [], following: [], acceptedChats: [], blockedUsers: [], chatCleared: {}, lastSeen: 0, note: '', noteAt: 0, createdAt: Date.now(), avatarVer: Date.now() };
      db.users.push(u);
      delete db.pending[username];
      await saveDb();
      return send(res, 201, { user: pub(u), created: true });
    }
    if (p === '/api/login' && req.method === 'POST') {
      const u = byName(body.username);
      if (!u) {
        db.pending = db.pending || {};
        if (db.pending[String(body.username || '').toLowerCase().trim()]) {
          return send(res, 403, { error: 'pehle Gmail wala code dalke account banao', needVerify: true, username: String(body.username || '').toLowerCase().trim() });
        }
        return send(res, 401, { error: 'galat username/password' });
      }
      if (u.passwordHash !== hash(body.password || '')) return send(res, 401, { error: 'galat username/password' });
      if (u.blocked) return send(res, 403, { error: 'account blocked hai' });
      if (u.email && !u.emailVerified) return send(res, 403, { error: 'pehle email verify karo', needVerify: true, username: u.username });
      u.lastLoginAt = Date.now(); await saveDb();
      // Message-request system ke liye: kaunsi chats accept ho chuki hain aur
      // kaun blocked hai — app ko login par hi mil jata hai (purane records par
      // ye fields na ho to khali array).
      return send(res, 200, { user: pub(u),
        acceptedChats: Array.isArray(u.acceptedChats) ? u.acceptedChats : [],
        blockedUsers: Array.isArray(u.blockedUsers) ? u.blockedUsers : [],
        note: typeof u.note === 'string' ? u.note : '', noteAt: typeof u.noteAt === 'number' ? u.noteAt : 0 });
    }
    // ===== v3.7/v3.8: Number + OTP login (SMS-ready, Telegram dusra) =====
    if (p === '/api/otp/send' && req.method === 'POST') {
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
        if (!TG_ON) out.devCode = code; // sirf local/demo mode (bot na ho tab)
        return send(res, 200, out);
      }
      // Number link nahi hai — link code do, baccha bot me code + number share karega
      db.pendingLinks = db.pendingLinks || {};
      let linkCode = '';
      do { linkCode = 'GW-' + String(Math.floor(1000 + Math.random() * 9000)); } while (db.pendingLinks[linkCode]);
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
        existing.lastLoginAt = Date.now(); await saveDb();
        return send(res, 200, loginResponse(existing));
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
        existing.lastLoginAt = Date.now(); await saveDb();
        return send(res, 200, loginResponse(existing));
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
      let username = '';
      for (let i = 0; i < 40 && !username; i++) {
        const cand = slug + String(Math.floor(1000 + Math.random() * 9000));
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
      await saveDb();
      const out = loginResponse(u); out.created = true;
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
      const username = String(url.searchParams.get('username') || '').slice(0, 60);
      return send(res, 200, livePublic(url.searchParams.get('class') || url.searchParams.get('cls') || 'deled', username));
    }
    if (p === '/api/live-test/submit' && req.method === 'POST') {
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'Pehle login karo, fir test do' });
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
        top3: top3rows.map(r => ({ rank: r.rank, username: r.username, name: r.name, score: r.score, total: r.total, prize: prizeForRank(t.prizes, r.rank), tier: liveTickTierFor(r) })),
        review: liveReviewFor(t, answers) });
    }
    if (p === '/api/users' && req.method === 'GET') {
      return send(res, 200, { users: db.users.filter(u => !u.blocked).map(pub) });
    }
    if (p === '/api/profile' && req.method === 'POST') {
      // Profile update: sirf wahi fields badlo jo body me bheje gaye hain
      // (name / bio / avatar). Avatar data URL ho sakta hai — ~700KB tak ki
      // string allow hai, usse badi reject (400). pub() me name/bio/avatar
      // pehle se shamil hain, to response me updated profile turant dikhta hai.
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'user nahi mila' });
      if (body.avatar !== undefined) {
        if (typeof body.avatar !== 'string' || body.avatar.length > 700 * 1024) {
          return send(res, 400, { error: 'avatar bahut bada hai (max ~700KB)' });
        }
      }
      if (body.name !== undefined) u.name = String(body.name);
      if (body.bio !== undefined) u.bio = String(body.bio);
      if (body.avatar !== undefined) {
        // v3.8 FIX: apni hi /api/avatar URL ko avatar bana kar save mat karo
        // (purane client se ye aa sakta tha — usse photo redirect-loop me
        // toot jata tha). Sirf data-URL ya bahari photo URL hi save ho.
        if (String(body.avatar).indexOf('/api/avatar') < 0) {
          if (u.avatar !== body.avatar) { u.avatar = body.avatar; u.avatarVer = Date.now(); }
        }
      }
      await saveDb();
      return send(res, 200, { ok: true, user: pub(u) });
    }
    if (p === '/api/profile/name' && req.method === 'POST') {
      // Display name badlo (username wahi rehta hai). Auth pattern baaki
      // profile endpoints jaisa hi hai: sirf username se (password nahi).
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'user nahi mila' });
      const nm = String(body.name || '').trim().slice(0, 40);
      if (!nm) return send(res, 400, { error: 'naam khali nahi ho sakta' });
      u.name = nm; await saveDb();
      return send(res, 200, { ok: true, user: pub(u) });
    }
    if (p === '/api/profile/rename' && req.method === 'POST') {
      // KHUD ka username badlo (owner/rename se alag — wo sirf display name
      // badalta hai aur owner power mangta hai). Validation: 3-20 chars,
      // sirf lowercase akshar/number/dot/underscore, dot se shuru/khatm
      // nahi. Dusra user ya pending signup pehle se rakhta ho to 409.
      // Wahi username ho to no-op 200. Badalne par cascadeUsernameRename
      // pure db me purana username naye se badal deta hai.
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'user nahi mila' });
      const nu = String(body.newUsername || '').toLowerCase().trim();
      if (!/^[a-z0-9._]{3,20}$/.test(nu) || nu.startsWith('.') || nu.endsWith('.')) {
        return send(res, 400, { error: 'username galat hai' });
      }
      if (nu === u.username) return send(res, 200, { ok: true, user: pub(u), username: nu });
      if (byName(nu)) return send(res, 409, { error: 'ye username kisi aur ka hai' });
      if (db.pending && db.pending[nu]) return send(res, 409, { error: 'ye username kisi aur ka hai' });
      const oldUn = u.username;
      cascadeUsernameRename(oldUn, nu);
      await saveDb();
      return send(res, 200, { ok: true, user: pub(u), username: nu, oldUsername: oldUn });
    }
    if (p === '/api/note' && req.method === 'POST') {
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'user nahi mila' });
      const nt = String(body.note || '').trim().slice(0, 60);
      u.note = nt; u.noteAt = nt ? Date.now() : 0;
      await saveDb();
      return send(res, 200, { ok: true, note: u.note, noteAt: u.noteAt });
    }
    if (p === '/api/presence' && req.method === 'POST') {
      // Presence heartbeat: app khula hai to har kuch second me ping aata
      // hai — lastSeen update hota hai, jisse DM list me "online" sirf unhi
      // ko dikhe jo sach me abhi app me hain. DB write bachane ke liye
      // saveDb sirf tab hota hai jab pichhla lastSeen 30 second se purana
      // ho; warna sirf memory update karke ok bhej dete hain.
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'user nahi mila' });
      const now = Date.now();
      const prev = typeof u.lastSeen === 'number' ? u.lastSeen : 0;
      u.lastSeen = now;
      if (now - prev > 30 * 1000) await saveDb();
      return send(res, 200, { ok: true, lastSeen: u.lastSeen });
    }
    if (p === '/api/stories' && req.method === 'POST') {
      // Story lagana: 24 ghante tak rehti hai. Image string chahiye
      // (data URL, ~1.5MB tak). views me dekhene walon ke username jama hote hain.
      const me = byName(body.username);
      if (!me) return send(res, 404, { error: 'user nahi mila' });
      const hasVideo = typeof body.video === 'string' && body.video.startsWith('data:video');
      if (!hasVideo && (typeof body.image !== 'string' || !body.image || body.image.length > 1.5 * 1024 * 1024)) {
        return send(res, 400, { error: 'story image chahiye (max ~1.5MB)' });
      }
      db.stories = db.stories || [];
      const story = { id: db.seq++, username: me.username, image: hasVideo ? '' : body.image,
        caption: body.caption ? String(body.caption) : '', at: Date.now(), views: [], likes: [] };
      if (typeof body.song === 'string' && body.song.startsWith('http') && body.song.length < 400) story.song = body.song;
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
      const by = byName(body.by);
      if (!isOwnerUser(by)) return send(res, 403, { error: 'ye power sirf owner account ke paas hai' });
      const t = byName(body.target);
      const nm = String(body.name || '').trim().slice(0, 40);
      if (!t || !nm) return send(res, 400, { error: 'target ya naam galat hai' });
      t.name = nm; await saveDb();
      return send(res, 200, { ok: true, user: pub(t) });
    }
    if (p === '/api/owner/verify' && req.method === 'POST') {
      const by = byName(body.by);
      if (!isOwnerUser(by)) return send(res, 403, { error: 'ye power sirf owner account ke paas hai' });
      const t = byName(body.target);
      if (!t) return send(res, 404, { error: 'user nahi mila' });
      t.verified = !!body.verified; await saveDb();
      return send(res, 200, { ok: true, user: pub(t) });
    }
    if (p === '/api/owner/delete-post' && req.method === 'POST') {
      const by = byName(body.by);
      if (!isOwnerUser(by)) return send(res, 403, { error: 'ye power sirf owner account ke paas hai' });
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
      const byUser = {};
      db.stories.forEach(s => {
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
      db.stories = db.stories || [];
      const story = db.stories.find(s => s.id === Number(body.storyId));
      if (!story) return send(res, 404, { error: 'story nahi mili' });
      const v = byName(body.viewer);
      const viewerName = v ? v.username : String(body.viewer || '').toLowerCase().trim();
      if (!viewerName) return send(res, 400, { error: 'viewer chahiye' });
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
      db.stories = db.stories || [];
      const story = db.stories.find(s => s.id === Number(body.storyId));
      if (!story) return send(res, 404, { error: 'story nahi mili' });
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'user nahi mila' });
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
      const idx = db.messages.findIndex(m => m.id === Number(body.messageId));
      if (idx < 0) return send(res, 404, { error: 'message nahi mila' });
      if (db.messages[idx].from !== String(body.from || '') && !isOwnerUser(byName(body.from))) return send(res, 403, { error: 'sirf apna message delete hoga' });
      db.messages.splice(idx, 1); await saveDb();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/chat/edit-message' && req.method === 'POST') {
      const m = db.messages.find(x => x.id === Number(body.messageId));
      if (!m) return send(res, 404, { error: 'message nahi mila' });
      const editor = byName(body.from);
      const ownerEdit = m.from !== String(body.from || '') && isOwnerUser(editor);
      if (m.from !== String(body.from || '') && !ownerEdit) return send(res, 403, { error: 'sirf apna message edit hoga' });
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
      const by = byName(body.by);
      if (!by) return send(res, 404, { error: 'user nahi mila' });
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
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'user nahi mila' });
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
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'user nahi mila' });
      u.crownUntil = Date.now() + 10 * 60 * 1000;
      await saveDb();
      return send(res, 200, { ok: true, crownUntil: u.crownUntil });
    }
    if (p === '/api/chat/clear-game' && req.method === 'POST') {
      // Naya game shuru hone par purane saare ttt: messages dono taraf se saaf.
      const a = String(body.user || ''), b = String(body.with || '');
      if (!a || !b) return send(res, 400, { error: 'user/with chahiye' });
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
      const u = byName(body.username);
      if (!u || typeof body.publicKey !== 'string' || body.publicKey.length > 4000) {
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
      const me = byName(fromName), other = byName(toName);
      if (!me || !other) return send(res, 404, { error: 'user nahi mila' });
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
      return send(res, 200, { ok: true, following, user: pub(other), me: pub(me) });
    }
    if (p === '/api/notifications' && req.method === 'GET') {
      // User ki notifications (abhi follow wali) — sabse nayi pehle, max 100.
      const me = String(url.searchParams.get('user') || '').toLowerCase().trim();
      if (!me) return send(res, 400, { error: 'user chahiye' });
      db.notifications = db.notifications || [];
      const list = db.notifications.filter(n => n.user === me)
        .slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 100);
      return send(res, 200, { ok: true, notifications: list });
    }
    if (p === '/api/notifications/read' && req.method === 'POST') {
      // User ki saari notifications read mark kar do.
      const me = byName(body.user);
      if (!me) return send(res, 404, { error: 'user nahi mila' });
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
      const me = byName(body.user), other = byName(body.target);
      if (!me || !other) return send(res, 404, { error: 'user nahi mila' });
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
      const posts = db.posts.slice().reverse().map(x => serializePost(x, true));
      return send(res, 200, { posts });
    }
    if (p === '/api/posts' && req.method === 'POST') {
      const me = byName(body.username);
      if (!me) return send(res, 400, { error: 'user nahi mila' });
      const post = { id: db.seq++, username: me.username, image: body.image || '',
        caption: body.caption || '', likedBy: [], baseLikes: 0, comments: [], createdAt: Date.now() };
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
      const post = db.posts.find(x => String(x.id) === String(body.postId));
      const me = byName(body.username);
      if (!post || !me) return send(res, 404, { error: 'post ya user nahi mila' });
      migratePost(post);
      const i = post.likedBy.indexOf(me.username);
      let liked;
      if (i >= 0) { post.likedBy.splice(i, 1); liked = false; }
      else { post.likedBy.push(me.username); liked = true; }
      await saveDb();
      return send(res, 200, { ok: true, liked, likes: (post.baseLikes || 0) + post.likedBy.length });
    }
    if (p === '/api/posts/comment' && req.method === 'POST') {
      const post = db.posts.find(x => x.id === body.postId);
      const me = byName(body.username);
      if (!post || !me || !body.text) return send(res, 400, { error: 'bad comment' });
      post.comments.push({ username: me.username, text: String(body.text), at: Date.now() });
      await saveDb(); return send(res, 200, { comments: post.comments });
    }
    if (p === '/api/posts/delete' && req.method === 'POST') {
      // Apni post delete: sirf post ka malik hi hata sakta hai.
      const post = db.posts.find(x => String(x.id) === String(body.postId));
      const me = byName(body.username);
      if (!post || !me) return send(res, 404, { error: 'post ya user nahi mila' });
      if (post.username !== me.username) return send(res, 403, { error: 'ye tumhari post nahi hai' });
      db.posts = db.posts.filter(x => x !== post);
      db.reports = (db.reports || []).filter(r => String(r.postId) !== String(post.id));
      await saveDb(); return send(res, 200, { ok: true });
    }
    if (p === '/api/posts/report' && req.method === 'POST') {
      const post = db.posts.find(x => String(x.id) === String(body.postId));
      const me = byName(body.username);
      if (!post || !me) return send(res, 404, { error: 'post ya user nahi mila' });
      if (!Array.isArray(db.reports)) db.reports = [];
      db.reports.push({ id: db.seq++, postId: post.id, postUser: post.username, by: me.username, reason: String(body.reason || 'Other').slice(0, 60), at: Date.now() });
      await saveDb(); return send(res, 200, { ok: true });
    }
    if (p === '/api/chat' && req.method === 'GET') {
      const me = url.searchParams.get('user'), other = url.searchParams.get('with');
      // Maine use block kiya hai to mujhe uski chat khali dikhegi.
      const meU = byName(me), otherU = byName(other);
      if (meU && otherU && (meU.blockedUsers || []).indexOf(otherU.username) >= 0) {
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
      });
      return send(res, 200, { messages: msgs });
    }
    if (p === '/api/chat/accept' && req.method === 'POST') {
      // Message request accept: partner ko meri acceptedChats me jodo —
      // uski chat ab Requests se main inbox me chali jayegi.
      const me = byName(body.user), other = byName(body.with);
      if (!me || !other) return send(res, 400, { error: 'user aur with dono chahiye' });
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
      const me = byName(url.searchParams.get('user'));
      if (!me) return send(res, 404, { error: 'user nahi mila' });
      const blockedList = me.blockedUsers || [];
      const myFollowing = me.following || [];
      const convos = {};
      db.messages.forEach(m => {
        let partner = null;
        if (m.from === me.username) partner = m.to;
        else if (m.to === me.username) partner = m.from;
        if (!partner || partner === me.username) return;
        if (blockedList.indexOf(partner) >= 0) return;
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
      const me = String(url.searchParams.get('user') || '').toLowerCase().trim();
      if (!me) return send(res, 400, { error: 'user chahiye' });
      const meU = byName(me);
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
      const me = byName(body.user), other = byName(body.with);
      if (!body.user || !body.with || !me || !other) return send(res, 400, { error: 'user aur with dono chahiye' });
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
      const me = byName(body.user), other = byName(body.with);
      if (!body.user || !body.with || !me || !other) return send(res, 400, { error: 'user aur with dono chahiye' });
      if (!me.chatCleared || typeof me.chatCleared !== 'object') me.chatCleared = {};
      me.chatCleared[other.username] = Date.now();
      await saveDb();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/app-version' && req.method === 'GET') {
      // Force update: app is endpoint se latest/min version check karta hai.
      return send(res, 200, { ok: true, latest: 55, min: 44,
        apkUrl: 'https://raw.githubusercontent.com/sagargramwasi/gramwasi-server/main/GramWasi.apk',
        notes: 'Version 3.8 — Email OTP login (4 ank), Telegram dusra rasta.' });
    }
    if (p === '/api/account/delete' && req.method === 'POST') {
      // Play Store policy: user apna account + data khud delete kar sake.
      const me = byName(body.username);
      if (!me) return send(res, 404, { error: 'user nahi mila' });
      if (!body.password || hash(String(body.password)) !== me.passwordHash) {
        return send(res, 401, { error: 'password galat hai' });
      }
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
      const from = byName(body.from), to = byName(body.to);
      const hasText = !!(body.text && String(body.text).trim());
      const hasImg = typeof body.image === 'string' && body.image.indexOf('data:image') === 0;
      const hasAud = typeof body.audio === 'string' && body.audio.indexOf('data:audio') === 0;
      if (!from || !to || (!hasText && !hasImg && !hasAud)) return send(res, 400, { error: 'bad message' });
      // Kisi ek taraf se bhi block hai to message nahi jayega.
      if ((from.blockedUsers || []).indexOf(to.username) >= 0 ||
          (to.blockedUsers || []).indexOf(from.username) >= 0) {
        return send(res, 403, { error: 'blocked' });
      }
      const m = { id: db.seq++, from: from.username, to: to.username, text: hasText ? String(body.text) : (hasImg ? '📷 Photo' : '🎤 Voice message'), at: Date.now(), read: false };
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
      return send(res, 201, { message: m });
    }
    // ===== v1.5: WebRTC call signaling =====
    // Signals db.signals me rehte hain (chat ki tarah db-backed, isliye
    // multiple Edge Function instances par bhi reliable) lekin chat se alag:
    // poll ka payload sirf signals hota hai (poori chat history nahi uthti),
    // 120s TTL par purane signals prune ho jate hain, aur koi signal kabhi
    // chat bubble / Telegram mirror me nahi jata.
    if (p === '/api/call/signal' && req.method === 'POST') {
      const from = byName(body.from), to = byName(body.to);
      if (!from || !to) return send(res, 400, { error: 'from/to galat hai' });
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
      const me = String(url.searchParams.get('user') || '').toLowerCase().trim();
      const other = String(url.searchParams.get('with') || '').toLowerCase().trim();
      const since = Number(url.searchParams.get('since') || 0) || 0;
      if (!me) return send(res, 400, { error: 'user chahiye' });
      if (!Array.isArray(db.signals)) db.signals = [];
      const cutS = Date.now() - 120000;
      const list = db.signals.filter(x => x && typeof x.at === 'number' && x.at >= cutS && x.id > since &&
        (other ? ((x.from === me && x.to === other) || (x.from === other && x.to === me)) : x.to === me));
      return send(res, 200, { ok: true, signals: list });
    }
    // Test result: rank SAB baccho ke best scores se gina jata hai
    // (leaderboard). Rank 1 par 3 din ka Blue Tick (testTickUntil).
    if (p === '/api/test-result' && req.method === 'POST') {
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'user nahi mila' });
      const num = (v, max) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(max, Math.round(n))) : 0; };
      const total = num(body.total, 10000);
      const score = num(body.score, total || 10000);
      const pct = total ? Math.round(score * 100 / total) : num(body.pct, 100);
      const test = String(body.test || '').slice(0, 60) || 'Test';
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
      return send(res, 200, { ok: true, rank: rk.rank, totalStudents: rk.totalStudents, top3: rk.top3, blueTickUntil: u.testTickUntil || 0 });
    }
    // Admin endpoints
    // ===== Admin Panel login endpoints (guard se pehle) =====
    if (p === '/api/admin/auth-status' && req.method === 'GET') {
      return send(res, 200, { ok: true, hasPassword: !!db.adminPassHash, tokenValid: adminTokenValid(req.headers['x-admin-token']) });
    }
    if (p === '/api/admin/login' && req.method === 'POST') {
      const id = String(body.id || '').trim().toLowerCase();
      const pw = String(body.password || '');
      if (!db.adminPassHash) return send(res, 400, { ok: false, error: 'password_set_nahi', needSet: true });
      const fails = db.adminLoginFails || { count: 0, until: 0 };
      if (fails.until > Date.now()) return send(res, 429, { ok: false, error: 'Bahut galat koshish — 10 minute baad try karo' });
      if (id !== ADMIN_ID || !checkAdminPassword(pw)) {
        fails.count = (fails.count || 0) + 1;
        if (fails.count >= 5) { fails.until = Date.now() + 10 * 60 * 1000; fails.count = 0; }
        db.adminLoginFails = fails; await saveDb();
        return send(res, 401, { ok: false, error: 'Galat Admin ID ya password' });
      }
      db.adminLoginFails = { count: 0, until: 0 };
      const token = issueAdminToken();
      await saveDb();
      return send(res, 200, { ok: true, token, id: ADMIN_ID });
    }
    if (p === '/api/admin/set-password' && req.method === 'POST') {
      // Suraksha: setup sirf sahi ADMIN_KEY ke saath, aur password set hote hi
      // ye rasta hamesha ke liye band (sirf change-password chalega).
      if (db.adminPassHash) return send(res, 403, { ok: false, error: 'Admin password pehle se set hai — setup band hai, login karo' });
      if (req.headers['x-admin-key'] !== ADMIN_KEY) return send(res, 403, { ok: false, error: 'Setup Key galat hai' });
      const id = String(body.id || '').trim().toLowerCase();
      const pw = String(body.password || '');
      if (id !== ADMIN_ID) return send(res, 401, { ok: false, error: 'Galat Admin ID' });
      if (pw.length < 6) return send(res, 400, { ok: false, error: 'Password kam se kam 6 akshar ka rakho' });
      setAdminPassword(pw);
      db.adminLoginFails = { count: 0, until: 0 };
      const token = issueAdminToken();
      await saveDb();
      return send(res, 200, { ok: true, token, id: ADMIN_ID });
    }
    if (p === '/api/admin/change-password' && req.method === 'POST') {
      const tok = body.token || req.headers['x-admin-token'];
      if (!adminTokenValid(tok) && req.headers['x-admin-key'] !== ADMIN_KEY) return send(res, 401, { ok: false, error: 'Pehle login karo' });
      if (!checkAdminPassword(body.oldPassword)) return send(res, 401, { ok: false, error: 'Purana password galat hai' });
      const npw = String(body.newPassword || '');
      if (npw.length < 6) return send(res, 400, { ok: false, error: 'Naya password kam se kam 6 akshar ka rakho' });
      setAdminPassword(npw);
      // current token rakho, baaki sab band
      const keep = {};
      if (tok && db.adminTokens && db.adminTokens[tok]) keep[tok] = db.adminTokens[tok];
      db.adminTokens = keep;
      await saveDb();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/admin/logout' && req.method === 'POST') {
      const tok = body.token || req.headers['x-admin-token'];
      if (tok && db.adminTokens) { delete db.adminTokens[tok]; await saveDb(); }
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
        if (typeof body.newPassword !== 'string' || body.newPassword.length < 4) {
          return send(res, 400, { error: 'newPassword kam se kam 4 character ka chahiye' });
        }
        u.passwordHash = hash(body.newPassword);
        await saveDb();
        return send(res, 200, { ok: true });
      }
      if (p === '/api/admin/delete-user' && req.method === 'POST') {
        // User ko pura hata do: uske posts, stories, bheje/paaye message,
        // aur dusro ki followers/following lists se uska naam bhi.
        const u = byName(body.username);
        if (!u) return send(res, 404, { error: 'user nahi mila' });
        const un = u.username;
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
        u.blocked = !!body.blocked; await saveDb();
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
    }
    send(res, 404, { error: 'route nahi mila' });
  } catch (e) {
    send(res, 500, { error: String(e && e.message || e) });
  }
}

// GramWasi backend server — zero-dependency Node.js
// Run: node server.js   (PORT env, default 8080)
// Data: SUPABASE_URL + SUPABASE_ANON_KEY set ho to Supabase (permanent, shared),
// warna data.json file next to this file (ya VERCEL/NETLIFY par /tmp).
// Admin API key: header x-admin-key: gramwasi-admin-123 (change before real use)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const PORT = process.env.PORT || 8080;
const ADMIN_KEY = process.env.ADMIN_KEY || 'gramwasi-admin-123';
const ADMIN_DEFAULT_ID = 'sagarjha'; // Admin Panel login ID (Sagar ki chuni ID; setup par db.adminId me store hoti hai)
// v3.9: Admin ID db.adminId se aati hai. Purane db me adminPassHash ho par
// adminId na ho (v3.8 fixed 'sagar' wala setup) to ID 'sagarjha' maano —
// password wahi rahega, setup dobara nahi khulega.
function adminId() { return (db && db.adminId) ? String(db.adminId).toLowerCase() : ADMIN_DEFAULT_ID; }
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
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY || '';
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
    passwordHash: hash('demo123'), verified: !!verified, blocked: false,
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
  const out = { users: [], posts: [], messages: [], stories: [], notifications: [], reports: [], signals: [], ytLikes: {}, testResults: [], testBest: {}, tgPhones: {}, otps: {}, otpsEmail: {}, pendingLinks: {}, phoneTokens: {}, emailTokens: {}, liveTests: [], liveResults: {}, seq: 1 };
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
    // v3.8: Scheduled Live Tests (prize wale) + results
    if (Array.isArray(d.liveTests)) out.liveTests = d.liveTests;
    if (plainObj(d.liveResults)) out.liveResults = d.liveResults;
    // v3.8: Admin Panel ID+password login (hash + session tokens)
    if (typeof d.adminId === 'string' && d.adminId) out.adminId = d.adminId;
    if (typeof d.adminPassHash === 'string' && d.adminPassHash) out.adminPassHash = d.adminPassHash;
    if (typeof d.adminSalt === 'string' && d.adminSalt) out.adminSalt = d.adminSalt;
    if (plainObj(d.adminTokens)) out.adminTokens = d.adminTokens;
    if (plainObj(d.adminLoginFails)) out.adminLoginFails = d.adminLoginFails;
    // v3.9: Admin panel se badalne wale class banners
    if (plainObj(d.banners)) out.banners = d.banners;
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
function otpHash(phone, code) { return hash('otp:' + phone + ':' + code); }
function emailOtpHash(email, code) { return hash('eotp:' + email + ':' + code); }
// v3.8: OTP ab 4 ank ka hai (email / Telegram / SMS — sab par).
// 4-digit kamzor hota hai, isliye sakhti: 5 min expiry, 3 galat par OTP
// invalid + 60 sec tak naya OTP nahi, aur 10 minute me max 3 OTP.
function makeOtpRec(store, key, hashFn) {
  const code = String(Math.floor(1000 + Math.random() * 9000));
  const prev = store[key] || {};
  const now = Date.now();
  const win = (now - (prev.winStart || 0) < 10 * 60 * 1000) ? prev : { winStart: now, count: 0 };
  store[key] = { hash: hashFn(key, code), exp: now + 5 * 60 * 1000, tries: 0, sentAt: now, count: (win.count || 0) + 1, winStart: win.winStart || now, cooldownUntil: prev.cooldownUntil || 0 };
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
  if (hashFn(key, code) !== o.hash) {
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
  return { user: pub(u),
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
  if (review) out.review = review;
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
// ===== Admin Panel login (ID + password) =====
function adminHashPw(pw, salt) { return crypto.createHash('sha256').update(salt + ':' + pw).digest('hex'); }
function adminTokenValid(tok) {
  if (!tok || typeof tok !== 'string') return false;
  const t = (db.adminTokens || {})[tok];
  return !!(t && t.exp > Date.now());
}
function pruneAdminTokens() {
  db.adminTokens = db.adminTokens || {};
  const now = Date.now();
  for (const k of Object.keys(db.adminTokens)) if (!db.adminTokens[k] || db.adminTokens[k].exp <= now) delete db.adminTokens[k];
}
function issueAdminToken() {
  pruneAdminTokens();
  const tok = crypto.randomBytes(24).toString('hex');
  db.adminTokens[tok] = { exp: Date.now() + 7 * 24 * 3600 * 1000, at: Date.now() };
  return tok;
}
function setAdminPassword(pw) {
  db.adminSalt = crypto.randomBytes(12).toString('hex');
  db.adminPassHash = adminHashPw(pw, db.adminSalt);
}
function checkAdminPassword(pw) {
  if (!db.adminPassHash || !db.adminSalt) return false;
  const h = adminHashPw(String(pw || ''), db.adminSalt);
  try { return crypto.timingSafeEqual(Buffer.from(h), Buffer.from(db.adminPassHash)); } catch (e) { return h === db.adminPassHash; }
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
function pub(u) {
  if (!u) return null;
  return { id: u.id, username: u.username, name: u.name, bio: u.bio, avatar: avatarOut(u),
    email: u.email || '', emailVerified: !!u.emailVerified,
    publicKey: u.publicKey || null,
    verified: u.verified, blocked: u.blocked,
    lastSeen: typeof u.lastSeen === 'number' ? u.lastSeen : 0,
    crownUntil: typeof u.crownUntil === 'number' ? u.crownUntil : 0,
    testTickUntil: typeof u.testTickUntil === 'number' ? u.testTickUntil : 0,
    permanentTick: !!u.permanentTick,
    liveTick: (u.liveTick && typeof u.liveTick === 'object' && u.liveTick.until > Date.now()) ? { tier: u.liveTick.tier, until: u.liveTick.until, liveId: u.liveTick.liveId || '' } : null,
    note: (u.note && (Date.now() - (u.noteAt || 0)) < 24 * 3600 * 1000) ? u.note : '',
    noteAt: typeof u.noteAt === 'number' ? u.noteAt : 0,
    ownerPower: isOwnerUser(u),
    followers: (u.followers || []).length, following: (u.following || []).length,
    followerList: u.followers || [], followingList: u.following || [] };
}
function byName(name) { return db.users.find(u => u.username === String(name || '').toLowerCase()); }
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
    swap(u.followers); swap(u.following); swap(u.acceptedChats); swap(u.blockedUsers);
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
    'Access-Control-Allow-Headers': 'Content-Type, x-admin-key, x-admin-token',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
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
    let d = '';
    req.on('data', c => { d += c; if (d.length > 2e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch (e) { resolve({}); } });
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
      res.writeHead(200, { 'Content-Type': mm[1] || 'image/jpeg', 'Content-Length': buf.length, 'Cache-Control': cc });
      res.end(buf); return;
    }
    // Apni hi avatar URL save ho gayi ho (purana client bug) to redirect
    // loop rokne ke liye fallback photo do.
    if (av.indexOf('/api/avatar') >= 0) { res.writeHead(302, { Location: 'https://picsum.photos/seed/' + encodeURIComponent(un) + '/200/200' }); res.end(); return; }
    res.writeHead(302, { Location: av }); res.end(); return;
  }
  if (p === '/api/media' && req.method === 'GET') {
    // Telegram par stored photo ko wapas dikhana: /api/media?postId=<id>
    const wantId = url.searchParams.get('postId');
    const msgId = url.searchParams.get('msgId');
    if (msgId) {
      const mm = (db.messages || []).find(x => String(x.id) === String(msgId));
      if (mm && mm.telegramFileId && TG_ON) {
        const j = await tgCall('getFile', { file_id: mm.telegramFileId });
        const fp = j && j.result && j.result.file_path;
        if (fp) { res.writeHead(302, { Location: 'https://api.telegram.org/file/bot' + TG_TOKEN + '/' + fp }); res.end(); return; }
      }
      // Telegram upload fail hua tha to message me fallback data-URL pada hai —
      // wahi serve karo, warna voice/photo hamesha ke liye atak jata tha.
      const mdu = mm && (mm.imageData || mm.audioData);
      if (mdu) {
        const mt = mdu.match(/^data:([^;,]+)/);
        const mbuf = Buffer.from(mdu.split(',')[1] || '', 'base64');
        res.writeHead(200, { 'Content-Type': mt ? mt[1] : 'application/octet-stream', 'Content-Length': mbuf.length, 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*' });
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
        res.writeHead(200, { 'Content-Type': mt ? mt[1] : 'application/octet-stream', 'Content-Length': dbuf.length, 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*' });
        res.end(dbuf); return;
      }
    }
    if (post.image) { res.writeHead(302, { Location: post.image }); res.end(); return; }
    if (post.telegramFileId && TG_ON) {
      const j = await tgCall('getFile', { file_id: post.telegramFileId });
      const fp = j && j.result && j.result.file_path;
      if (fp) { res.writeHead(302, { Location: 'https://api.telegram.org/file/bot' + TG_TOKEN + '/' + fp }); res.end(); return; }
    }
    send(res, 404, { error: 'media nahi mila' }); return;
  }
  if (p === '/api/telegram/discover' && req.method === 'GET') {
    // Bot ko channel me add karke channel me ek message bhejo, fir ye kholo —
    // chat id dikh jayegi jo TELEGRAM_CHAT_ID me dalni hai. (Admin only)
    if (req.headers['x-admin-key'] !== ADMIN_KEY && !adminTokenValid(req.headers['x-admin-token'])) { send(res, 401, { error: 'admin key chahiye' }); return; }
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
  // Har POST handler se pehle DB fresh kar lo (upar refreshBeforeMutation
  // dekho) — mutation kabhi purane snapshot par nahi chalna chahiye.
  if (req.method === 'POST') await refreshBeforeMutation();
  const isAdmin = req.headers['x-admin-key'] === ADMIN_KEY || adminTokenValid(req.headers['x-admin-token']);

  try {
    if (p === '/api/signup' && req.method === 'POST') {
      // PENDING signup: account abhi NAHI banta. Sirf ek pending entry banti hai
      // aur code Gmail par jata hai. Sahi code dalne par hi account create hoga.
      const username = String(body.username || '').toLowerCase().trim();
      const email = String(body.email || '').toLowerCase().trim();
      if (!username || !body.password) return send(res, 400, { error: 'username aur password chahiye' });
      if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return send(res, 400, { error: 'sahi Gmail/email dalo' });
      if (byName(username)) return send(res, 409, { error: 'username pehle se liya gaya hai, dusra chuno' });
      // Pending signup bhi username ko hold karta hai: kisi AUR email wale ka
      // pending hai to ye username nahi mil sakta. Wahi email ho to allow —
      // pending overwrite hokar naya code jayega (resend jaisa).
      db.pending = db.pending || {};
      const heldPend = db.pending[username];
      if (heldPend && heldPend.email !== email) return send(res, 409, { error: 'username pehle se liya gaya hai, dusra chuno' });
      if (db.users.some(x => x.email === email)) return send(res, 409, { error: 'is email se pehle hi account hai' });
      const code = String(Math.floor(1000 + Math.random() * 9000));
      db.pending = db.pending || {};
      db.pending[username] = { username, name: body.name || username, email,
        passwordHash: hash(body.password), code, codeAt: Date.now() };
      await saveDb();
      const sent = await sendMail(email, 'GramWasi verification code',
        'Namaste!\n\nTumhara GramWasi verification code hai: ' + code + '\n\nYe code 15 minute tak valid hai. Sahi code dalne par hi tumhara account banega.\n\n— GramWasi team');
      if (!MAIL_CONFIGURED) console.log('[DEMO MAIL] ' + email + ' ka verification code: ' + code);
      const out = { needVerify: true, pending: true, mailSent: sent };
      if (!MAIL_CONFIGURED) out.devCode = code; // demo mode only; mail service judne par code sirf Gmail par jayega
      return send(res, 201, out);
    }
    if (p === '/api/resend-code' && req.method === 'POST') {
      const username = String(body.username || '').toLowerCase().trim();
      db.pending = db.pending || {};
      const pend = db.pending[username];
      if (!pend) return send(res, 404, { error: 'pending signup nahi mila, pehle signup karo' });
      pend.code = String(Math.floor(1000 + Math.random() * 9000));
      pend.codeAt = Date.now(); await saveDb();
      const sent = await sendMail(pend.email, 'GramWasi verification code',
        'Tumhara naya GramWasi verification code hai: ' + pend.code + '\nYe code 15 minute tak valid hai.');
      const out = { needVerify: true, mailSent: sent };
      if (!MAIL_CONFIGURED) out.devCode = pend.code;
      return send(res, 200, out);
    }
    if (p === '/api/verify-email' && req.method === 'POST') {
      // Sahi code = tab account BANTA hai. Galat code par kuch nahi banta.
      // Username pehle se kisi verified user ka hai to bina saboot ke success
      // NAHI milta — sirf wahi banda dobara verify ho sakta hai jiska pending
      // email usi account ke email se match kare AUR code sahi ho.
      const username = String(body.username || '').toLowerCase().trim();
      db.pending = db.pending || {};
      const pend = db.pending[username];
      const existing = byName(username);
      if (existing && existing.emailVerified) {
        if (pend && String(body.code || '') === pend.code && pend.email === existing.email) {
          delete db.pending[username]; await saveDb();
          return send(res, 200, { user: pub(existing), already: true });
        }
        // Dusre email wala pending is username par kabza nahi rakh sakta — hata do.
        if (pend && pend.email !== existing.email) { delete db.pending[username]; await saveDb(); }
        return send(res, 409, { error: 'ye username pehle se liya gaya hai — login karo ya dusra username chuno' });
      }
      if (!pend) return send(res, 404, { error: 'pehle signup karke code lo' });
      if (String(body.code || '') !== pend.code) return send(res, 400, { error: 'galat code — account nahi bana' });
      if (Date.now() - (pend.codeAt || 0) > 15 * 60 * 1000) { delete db.pending[username]; await saveDb(); return send(res, 400, { error: 'code expire ho gaya, dobara signup karo' }); }
      // Aakhri safety check, account bante hi pehle: is username ka user pehle
      // se maujood hai to DOOSRA account kabhi nahi banna chahiye.
      if (byName(username)) return send(res, 409, { error: 'ye username pehle se liya gaya hai — login karo ya dusra username chuno' });
      const u = { id: db.seq++, username, name: pend.name, bio: '', email: pend.email,
        emailVerified: true,
        avatar: 'https://picsum.photos/seed/' + username + '/150/150',
        passwordHash: pend.passwordHash, verified: false, blocked: false,
        followers: [], following: [], acceptedChats: [], blockedUsers: [], chatCleared: {}, lastSeen: 0, note: '', noteAt: 0, createdAt: Date.now(), avatarVer: Date.now() };
      db.users.push(u);
      delete db.pending[username];
      await saveDb();
      return send(res, 201, { user: pub(u), created: true });
    }
    if (p === '/api/login' && req.method === 'POST') {
      const u = byName(body.username);
      if (!u) {
        db.pending = db.pending || {};
        if (db.pending[String(body.username || '').toLowerCase().trim()]) {
          return send(res, 403, { error: 'pehle Gmail wala code dalke account banao', needVerify: true, username: String(body.username || '').toLowerCase().trim() });
        }
        return send(res, 401, { error: 'galat username/password' });
      }
      if (u.passwordHash !== hash(body.password || '')) return send(res, 401, { error: 'galat username/password' });
      if (u.blocked) return send(res, 403, { error: 'account blocked hai' });
      if (u.email && !u.emailVerified) return send(res, 403, { error: 'pehle email verify karo', needVerify: true, username: u.username });
      u.lastLoginAt = Date.now(); await saveDb();
      // Message-request system ke liye: kaunsi chats accept ho chuki hain aur
      // kaun blocked hai — app ko login par hi mil jata hai (purane records par
      // ye fields na ho to khali array).
      return send(res, 200, { user: pub(u),
        acceptedChats: Array.isArray(u.acceptedChats) ? u.acceptedChats : [],
        blockedUsers: Array.isArray(u.blockedUsers) ? u.blockedUsers : [],
        note: typeof u.note === 'string' ? u.note : '', noteAt: typeof u.noteAt === 'number' ? u.noteAt : 0 });
    }
    // ===== v3.7/v3.8: Number + OTP login (SMS-ready, Telegram dusra) =====
    if (p === '/api/otp/send' && req.method === 'POST') {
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
        if (!TG_ON) out.devCode = code; // sirf local/demo mode (bot na ho tab)
        return send(res, 200, out);
      }
      // Number link nahi hai — link code do, baccha bot me code + number share karega
      db.pendingLinks = db.pendingLinks || {};
      let linkCode = '';
      do { linkCode = 'GW-' + String(Math.floor(1000 + Math.random() * 9000)); } while (db.pendingLinks[linkCode]);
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
        existing.lastLoginAt = Date.now(); await saveDb();
        return send(res, 200, loginResponse(existing));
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
        existing.lastLoginAt = Date.now(); await saveDb();
        return send(res, 200, loginResponse(existing));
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
      let username = '';
      for (let i = 0; i < 40 && !username; i++) {
        const cand = slug + String(Math.floor(1000 + Math.random() * 9000));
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
      await saveDb();
      const out = loginResponse(u); out.created = true;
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
      const username = String(url.searchParams.get('username') || '').slice(0, 60);
      return send(res, 200, livePublic(url.searchParams.get('class') || url.searchParams.get('cls') || 'deled', username));
    }
    if (p === '/api/live-test/submit' && req.method === 'POST') {
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'Pehle login karo, fir test do' });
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
        top3: top3rows.map(r => ({ rank: r.rank, username: r.username, name: r.name, score: r.score, total: r.total, prize: prizeForRank(t.prizes, r.rank), tier: liveTickTierFor(r) })),
        review: liveReviewFor(t, answers) });
    }
    if (p === '/api/users' && req.method === 'GET') {
      // v3.9 BLOCK (jodi-wise): ?user=me ho to sirf USI jodi me chhupao —
      // jise maine block kiya, aur jisne mujhe block kiya, dono mujhe nahi
      // dikhenge. Baaki sab ko sab normal dikhte hain (global kuch nahi).
      const meU = byName(url.searchParams.get('user'));
      let list = db.users.filter(u => !u.blocked);
      if (meU) list = list.filter(u => u.username === meU.username || !blockedEither(meU, u));
      return send(res, 200, { users: list.map(pub) });
    }
    if (p === '/api/search' && req.method === 'GET') {
      // v3.9: username/naam search (partial + exact). Block jodi dono taraf
      // chhupi rehti hai; teesre user ko sab normal dikhta hai.
      const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
      const meU = byName(url.searchParams.get('user'));
      if (!q) return send(res, 200, { ok: true, users: [] });
      let hits = db.users.filter(u => !u.blocked &&
        (u.username.toLowerCase().indexOf(q) >= 0 || String(u.name || '').toLowerCase().indexOf(q) >= 0));
      if (meU) hits = hits.filter(u => u.username !== meU.username && !blockedEither(meU, u));
      hits.sort((a, b) => {
        const ea = a.username.toLowerCase() === q ? 0 : 1, eb = b.username.toLowerCase() === q ? 0 : 1;
        if (ea !== eb) return ea - eb;
        return a.username.localeCompare(b.username);
      });
      return send(res, 200, { ok: true, users: hits.slice(0, 30).map(pub) });
    }
    if (p === '/api/block' && req.method === 'POST') {
      const me = byName(body.user), other = byName(body.target);
      if (!me || !other) return send(res, 404, { error: 'user nahi mila' });
      if (me.username === other.username) return send(res, 400, { error: 'khud ko block nahi kar sakte' });
      setUserBlock(me, other, true);
      await saveDb();
      return send(res, 200, { ok: true, blocked: true });
    }
    if (p === '/api/unblock' && req.method === 'POST') {
      const me = byName(body.user), other = byName(body.target);
      if (!me || !other) return send(res, 404, { error: 'user nahi mila' });
      setUserBlock(me, other, false);
      await saveDb();
      return send(res, 200, { ok: true, blocked: false });
    }
    if (p === '/api/blocked' && req.method === 'GET') {
      const me = byName(url.searchParams.get('user'));
      if (!me) return send(res, 404, { error: 'user nahi mila' });
      const users = (me.blockedUsers || []).map(n => byName(n)).filter(Boolean).map(pub);
      return send(res, 200, { ok: true, users });
    }
    if (p === '/api/profile' && req.method === 'POST') {
      // Profile update: sirf wahi fields badlo jo body me bheje gaye hain
      // (name / bio / avatar). Avatar data URL ho sakta hai — ~700KB tak ki
      // string allow hai, usse badi reject (400). pub() me name/bio/avatar
      // pehle se shamil hain, to response me updated profile turant dikhta hai.
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'user nahi mila' });
      if (body.avatar !== undefined) {
        if (typeof body.avatar !== 'string' || body.avatar.length > 700 * 1024) {
          return send(res, 400, { error: 'avatar bahut bada hai (max ~700KB)' });
        }
      }
      if (body.name !== undefined) u.name = String(body.name);
      if (body.bio !== undefined) u.bio = String(body.bio);
      if (body.avatar !== undefined) {
        // v3.8 FIX: apni hi /api/avatar URL ko avatar bana kar save mat karo
        // (purane client se ye aa sakta tha — usse photo redirect-loop me
        // toot jata tha). Sirf data-URL ya bahari photo URL hi save ho.
        if (String(body.avatar).indexOf('/api/avatar') < 0) {
          if (u.avatar !== body.avatar) { u.avatar = body.avatar; u.avatarVer = Date.now(); }
        }
      }
      await saveDb();
      return send(res, 200, { ok: true, user: pub(u) });
    }
    if (p === '/api/profile/name' && req.method === 'POST') {
      // Display name badlo (username wahi rehta hai). Auth pattern baaki
      // profile endpoints jaisa hi hai: sirf username se (password nahi).
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'user nahi mila' });
      const nm = String(body.name || '').trim().slice(0, 40);
      if (!nm) return send(res, 400, { error: 'naam khali nahi ho sakta' });
      u.name = nm; await saveDb();
      return send(res, 200, { ok: true, user: pub(u) });
    }
    if (p === '/api/profile/rename' && req.method === 'POST') {
      // KHUD ka username badlo (owner/rename se alag — wo sirf display name
      // badalta hai aur owner power mangta hai). Validation: 3-20 chars,
      // sirf lowercase akshar/number/dot/underscore, dot se shuru/khatm
      // nahi. Dusra user ya pending signup pehle se rakhta ho to 409.
      // Wahi username ho to no-op 200. Badalne par cascadeUsernameRename
      // pure db me purana username naye se badal deta hai.
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'user nahi mila' });
      const nu = String(body.newUsername || '').toLowerCase().trim();
      if (!/^[a-z0-9._]{3,20}$/.test(nu) || nu.startsWith('.') || nu.endsWith('.')) {
        return send(res, 400, { error: 'username galat hai' });
      }
      if (nu === u.username) return send(res, 200, { ok: true, user: pub(u), username: nu });
      if (byName(nu)) return send(res, 409, { error: 'ye username kisi aur ka hai' });
      if (db.pending && db.pending[nu]) return send(res, 409, { error: 'ye username kisi aur ka hai' });
      const oldUn = u.username;
      cascadeUsernameRename(oldUn, nu);
      await saveDb();
      return send(res, 200, { ok: true, user: pub(u), username: nu, oldUsername: oldUn });
    }
    if (p === '/api/note' && req.method === 'POST') {
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'user nahi mila' });
      const nt = String(body.note || '').trim().slice(0, 60);
      u.note = nt; u.noteAt = nt ? Date.now() : 0;
      await saveDb();
      return send(res, 200, { ok: true, note: u.note, noteAt: u.noteAt });
    }
    if (p === '/api/presence' && req.method === 'POST') {
      // Presence heartbeat: app khula hai to har kuch second me ping aata
      // hai — lastSeen update hota hai, jisse DM list me "online" sirf unhi
      // ko dikhe jo sach me abhi app me hain. DB write bachane ke liye
      // saveDb sirf tab hota hai jab pichhla lastSeen 30 second se purana
      // ho; warna sirf memory update karke ok bhej dete hain.
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'user nahi mila' });
      const now = Date.now();
      const prev = typeof u.lastSeen === 'number' ? u.lastSeen : 0;
      u.lastSeen = now;
      if (now - prev > 30 * 1000) await saveDb();
      return send(res, 200, { ok: true, lastSeen: u.lastSeen });
    }
    if (p === '/api/stories' && req.method === 'POST') {
      // Story lagana: 24 ghante tak rehti hai. Image string chahiye
      // (data URL, ~1.5MB tak). views me dekhene walon ke username jama hote hain.
      const me = byName(body.username);
      if (!me) return send(res, 404, { error: 'user nahi mila' });
      const hasVideo = typeof body.video === 'string' && body.video.startsWith('data:video');
      if (!hasVideo && (typeof body.image !== 'string' || !body.image || body.image.length > 1.5 * 1024 * 1024)) {
        return send(res, 400, { error: 'story image chahiye (max ~1.5MB)' });
      }
      db.stories = db.stories || [];
      const story = { id: db.seq++, username: me.username, image: hasVideo ? '' : body.image,
        caption: body.caption ? String(body.caption) : '', at: Date.now(), views: [], likes: [] };
      if (typeof body.song === 'string' && body.song.startsWith('http') && body.song.length < 400) story.song = body.song;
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
      const by = byName(body.by);
      if (!isOwnerUser(by)) return send(res, 403, { error: 'ye power sirf owner account ke paas hai' });
      const t = byName(body.target);
      const nm = String(body.name || '').trim().slice(0, 40);
      if (!t || !nm) return send(res, 400, { error: 'target ya naam galat hai' });
      t.name = nm; await saveDb();
      return send(res, 200, { ok: true, user: pub(t) });
    }
    if (p === '/api/owner/verify' && req.method === 'POST') {
      const by = byName(body.by);
      if (!isOwnerUser(by)) return send(res, 403, { error: 'ye power sirf owner account ke paas hai' });
      const t = byName(body.target);
      if (!t) return send(res, 404, { error: 'user nahi mila' });
      t.verified = !!body.verified; await saveDb();
      return send(res, 200, { ok: true, user: pub(t) });
    }
    if (p === '/api/owner/delete-post' && req.method === 'POST') {
      const by = byName(body.by);
      if (!isOwnerUser(by)) return send(res, 403, { error: 'ye power sirf owner account ke paas hai' });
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
      // v3.9 BLOCK (jodi-wise): ?user=me ho to block-jodi ki stories chhupao.
      const meU = byName(url.searchParams.get('user'));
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
      db.stories = db.stories || [];
      const story = db.stories.find(s => s.id === Number(body.storyId));
      if (!story) return send(res, 404, { error: 'story nahi mili' });
      const v = byName(body.viewer);
      const viewerName = v ? v.username : String(body.viewer || '').toLowerCase().trim();
      if (!viewerName) return send(res, 400, { error: 'viewer chahiye' });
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
      db.stories = db.stories || [];
      const story = db.stories.find(s => s.id === Number(body.storyId));
      if (!story) return send(res, 404, { error: 'story nahi mili' });
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'user nahi mila' });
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
      const idx = db.messages.findIndex(m => m.id === Number(body.messageId));
      if (idx < 0) return send(res, 404, { error: 'message nahi mila' });
      if (db.messages[idx].from !== String(body.from || '') && !isOwnerUser(byName(body.from))) return send(res, 403, { error: 'sirf apna message delete hoga' });
      db.messages.splice(idx, 1); await saveDb();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/chat/edit-message' && req.method === 'POST') {
      const m = db.messages.find(x => x.id === Number(body.messageId));
      if (!m) return send(res, 404, { error: 'message nahi mila' });
      const editor = byName(body.from);
      const ownerEdit = m.from !== String(body.from || '') && isOwnerUser(editor);
      if (m.from !== String(body.from || '') && !ownerEdit) return send(res, 403, { error: 'sirf apna message edit hoga' });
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
      const by = byName(body.by);
      if (!by) return send(res, 404, { error: 'user nahi mila' });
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
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'user nahi mila' });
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
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'user nahi mila' });
      u.crownUntil = Date.now() + 10 * 60 * 1000;
      await saveDb();
      return send(res, 200, { ok: true, crownUntil: u.crownUntil });
    }
    if (p === '/api/chat/clear-game' && req.method === 'POST') {
      // Naya game shuru hone par purane saare ttt: messages dono taraf se saaf.
      const a = String(body.user || ''), b = String(body.with || '');
      if (!a || !b) return send(res, 400, { error: 'user/with chahiye' });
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
      const u = byName(body.username);
      if (!u || typeof body.publicKey !== 'string' || body.publicKey.length > 4000) {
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
      const me = byName(fromName), other = byName(toName);
      if (!me || !other) return send(res, 404, { error: 'user nahi mila' });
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
      return send(res, 200, { ok: true, following, user: pub(other), me: pub(me) });
    }
    if (p === '/api/notifications' && req.method === 'GET') {
      // User ki notifications (abhi follow wali) — sabse nayi pehle, max 100.
      const me = String(url.searchParams.get('user') || '').toLowerCase().trim();
      if (!me) return send(res, 400, { error: 'user chahiye' });
      db.notifications = db.notifications || [];
      // v3.9 BLOCK (jodi-wise): block-jodi ke actor ki notifications chhupao.
      const meU = byName(me);
      const list = db.notifications.filter(n => n.user === me)
        .filter(n => { if (!meU) return true; const a = byName(n.by || n.from || n.actor); return !a || !blockedEither(meU, a); })
        .slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 100);
      return send(res, 200, { ok: true, notifications: list });
    }
    if (p === '/api/notifications/read' && req.method === 'POST') {
      // User ki saari notifications read mark kar do.
      const me = byName(body.user);
      if (!me) return send(res, 404, { error: 'user nahi mila' });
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
      const me = byName(body.user), other = byName(body.target);
      if (!me || !other) return send(res, 404, { error: 'user nahi mila' });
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
      // v3.9 BLOCK (jodi-wise): ?user=me ho to block-jodi ke posts chhupao.
      const meU = byName(url.searchParams.get('user'));
      let raw = db.posts.slice().reverse();
      if (meU) raw = raw.filter(x => { const a = byName(x.username); return !a || a.username === meU.username || !blockedEither(meU, a); });
      const posts = raw.map(x => serializePost(x, true));
      return send(res, 200, { posts });
    }
    if (p === '/api/posts' && req.method === 'POST') {
      const me = byName(body.username);
      if (!me) return send(res, 400, { error: 'user nahi mila' });
      const post = { id: db.seq++, username: me.username, image: body.image || '',
        caption: body.caption || '', likedBy: [], baseLikes: 0, comments: [], createdAt: Date.now() };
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
      const post = db.posts.find(x => String(x.id) === String(body.postId));
      const me = byName(body.username);
      if (!post || !me) return send(res, 404, { error: 'post ya user nahi mila' });
      migratePost(post);
      const i = post.likedBy.indexOf(me.username);
      let liked;
      if (i >= 0) { post.likedBy.splice(i, 1); liked = false; }
      else { post.likedBy.push(me.username); liked = true; }
      await saveDb();
      return send(res, 200, { ok: true, liked, likes: (post.baseLikes || 0) + post.likedBy.length });
    }
    if (p === '/api/posts/comment' && req.method === 'POST') {
      const post = db.posts.find(x => x.id === body.postId);
      const me = byName(body.username);
      if (!post || !me || !body.text) return send(res, 400, { error: 'bad comment' });
      post.comments.push({ username: me.username, text: String(body.text), at: Date.now() });
      await saveDb(); return send(res, 200, { comments: post.comments });
    }
    if (p === '/api/posts/delete' && req.method === 'POST') {
      // Apni post delete: sirf post ka malik hi hata sakta hai.
      const post = db.posts.find(x => String(x.id) === String(body.postId));
      const me = byName(body.username);
      if (!post || !me) return send(res, 404, { error: 'post ya user nahi mila' });
      if (post.username !== me.username) return send(res, 403, { error: 'ye tumhari post nahi hai' });
      db.posts = db.posts.filter(x => x !== post);
      db.reports = (db.reports || []).filter(r => String(r.postId) !== String(post.id));
      await saveDb(); return send(res, 200, { ok: true });
    }
    if (p === '/api/posts/report' && req.method === 'POST') {
      const post = db.posts.find(x => String(x.id) === String(body.postId));
      const me = byName(body.username);
      if (!post || !me) return send(res, 404, { error: 'post ya user nahi mila' });
      if (!Array.isArray(db.reports)) db.reports = [];
      db.reports.push({ id: db.seq++, postId: post.id, postUser: post.username, by: me.username, reason: String(body.reason || 'Other').slice(0, 60), at: Date.now() });
      await saveDb(); return send(res, 200, { ok: true });
    }
    if (p === '/api/chat' && req.method === 'GET') {
      const me = url.searchParams.get('user'), other = url.searchParams.get('with');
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
      });
      return send(res, 200, { messages: msgs });
    }
    if (p === '/api/chat/accept' && req.method === 'POST') {
      // Message request accept: partner ko meri acceptedChats me jodo —
      // uski chat ab Requests se main inbox me chali jayegi.
      const me = byName(body.user), other = byName(body.with);
      if (!me || !other) return send(res, 400, { error: 'user aur with dono chahiye' });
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
      const me = byName(url.searchParams.get('user'));
      if (!me) return send(res, 404, { error: 'user nahi mila' });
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
      const me = String(url.searchParams.get('user') || '').toLowerCase().trim();
      if (!me) return send(res, 400, { error: 'user chahiye' });
      const meU = byName(me);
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
      const me = byName(body.user), other = byName(body.with);
      if (!body.user || !body.with || !me || !other) return send(res, 400, { error: 'user aur with dono chahiye' });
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
      const me = byName(body.user), other = byName(body.with);
      if (!body.user || !body.with || !me || !other) return send(res, 400, { error: 'user aur with dono chahiye' });
      if (!me.chatCleared || typeof me.chatCleared !== 'object') me.chatCleared = {};
      me.chatCleared[other.username] = Date.now();
      await saveDb();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/app-version' && req.method === 'GET') {
      // Force update: app is endpoint se latest/min version check karta hai.
      return send(res, 200, { ok: true, latest: 56, min: 44,
        apkUrl: 'https://raw.githubusercontent.com/sagargramwasi/gramwasi-server/main/GramWasi.apk',
        notes: 'Version 3.9 — Instagram DM button, Permanent Blue Tick, naya banner system.' });
    }
    if (p === '/api/banner' && req.method === 'GET') {
      // v3.9: Admin panel se set kiya class banner. Na ho to khali — app local banner dikhata hai.
      const cls = String(url.searchParams.get('class') || 'deled');
      const img = (db.banners && typeof db.banners[cls] === 'string') ? db.banners[cls] : '';
      return send(res, 200, { ok: true, classKey: cls, image: img });
    }
    if (p === '/api/account/delete' && req.method === 'POST') {
      // Play Store policy: user apna account + data khud delete kar sake.
      const me = byName(body.username);
      if (!me) return send(res, 404, { error: 'user nahi mila' });
      if (!body.password || hash(String(body.password)) !== me.passwordHash) {
        return send(res, 401, { error: 'password galat hai' });
      }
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
      const from = byName(body.from), to = byName(body.to);
      const hasText = !!(body.text && String(body.text).trim());
      const hasImg = typeof body.image === 'string' && body.image.indexOf('data:image') === 0;
      const hasAud = typeof body.audio === 'string' && body.audio.indexOf('data:audio') === 0;
      if (!from || !to || (!hasText && !hasImg && !hasAud)) return send(res, 400, { error: 'bad message' });
      // Kisi ek taraf se bhi block hai to message nahi jayega.
      if ((from.blockedUsers || []).indexOf(to.username) >= 0 ||
          (to.blockedUsers || []).indexOf(from.username) >= 0) {
        return send(res, 403, { error: 'blocked' });
      }
      const m = { id: db.seq++, from: from.username, to: to.username, text: hasText ? String(body.text) : (hasImg ? '📷 Photo' : '🎤 Voice message'), at: Date.now(), read: false };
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
      return send(res, 201, { message: m });
    }
    // ===== v1.5: WebRTC call signaling =====
    // Signals db.signals me rehte hain (chat ki tarah db-backed, isliye
    // multiple Edge Function instances par bhi reliable) lekin chat se alag:
    // poll ka payload sirf signals hota hai (poori chat history nahi uthti),
    // 120s TTL par purane signals prune ho jate hain, aur koi signal kabhi
    // chat bubble / Telegram mirror me nahi jata.
    if (p === '/api/call/signal' && req.method === 'POST') {
      const from = byName(body.from), to = byName(body.to);
      if (!from || !to) return send(res, 400, { error: 'from/to galat hai' });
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
      const me = String(url.searchParams.get('user') || '').toLowerCase().trim();
      const other = String(url.searchParams.get('with') || '').toLowerCase().trim();
      const since = Number(url.searchParams.get('since') || 0) || 0;
      if (!me) return send(res, 400, { error: 'user chahiye' });
      if (!Array.isArray(db.signals)) db.signals = [];
      const cutS = Date.now() - 120000;
      const list = db.signals.filter(x => x && typeof x.at === 'number' && x.at >= cutS && x.id > since &&
        (other ? ((x.from === me && x.to === other) || (x.from === other && x.to === me)) : x.to === me));
      return send(res, 200, { ok: true, signals: list });
    }
    // Test result: rank SAB baccho ke best scores se gina jata hai
    // (leaderboard). Rank 1 par 3 din ka Blue Tick (testTickUntil).
    if (p === '/api/test-result' && req.method === 'POST') {
      const u = byName(body.username);
      if (!u) return send(res, 404, { error: 'user nahi mila' });
      const num = (v, max) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(max, Math.round(n))) : 0; };
      const total = num(body.total, 10000);
      const score = num(body.score, total || 10000);
      const pct = total ? Math.round(score * 100 / total) : num(body.pct, 100);
      const test = String(body.test || '').slice(0, 60) || 'Test';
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
      return send(res, 200, { ok: true, rank: rk.rank, totalStudents: rk.totalStudents, top3: rk.top3, blueTickUntil: u.testTickUntil || 0 });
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
      if (id !== adminId() || !checkAdminPassword(pw)) {
        fails.count = (fails.count || 0) + 1;
        if (fails.count >= 5) { fails.until = Date.now() + 10 * 60 * 1000; fails.count = 0; }
        db.adminLoginFails = fails; await saveDb();
        return send(res, 401, { ok: false, error: 'Galat Admin ID ya password' });
      }
      db.adminLoginFails = { count: 0, until: 0 };
      const token = issueAdminToken();
      await saveDb();
      return send(res, 200, { ok: true, token, id: adminId() });
    }
    if (p === '/api/admin/set-password' && req.method === 'POST') {
      // Suraksha: setup sirf sahi ADMIN_KEY ke saath, aur password set hote hi
      // ye rasta hamesha ke liye band (sirf change-password chalega).
      if (db.adminPassHash) return send(res, 403, { ok: false, error: 'Admin password pehle se set hai — setup band hai, login karo' });
      if (req.headers['x-admin-key'] !== ADMIN_KEY) return send(res, 403, { ok: false, error: 'Setup Key galat hai' });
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
      if (!adminTokenValid(tok) && req.headers['x-admin-key'] !== ADMIN_KEY) return send(res, 401, { ok: false, error: 'Pehle login karo' });
      if (!checkAdminPassword(body.oldPassword)) return send(res, 401, { ok: false, error: 'Purana password galat hai' });
      const npw = String(body.newPassword || '');
      if (npw.length < 6) return send(res, 400, { ok: false, error: 'Naya password kam se kam 6 akshar ka rakho' });
      setAdminPassword(npw);
      // current token rakho, baaki sab band
      const keep = {};
      if (tok && db.adminTokens && db.adminTokens[tok]) keep[tok] = db.adminTokens[tok];
      db.adminTokens = keep;
      await saveDb();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/admin/logout' && req.method === 'POST') {
      const tok = body.token || req.headers['x-admin-token'];
      if (tok && db.adminTokens) { delete db.adminTokens[tok]; await saveDb(); }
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
        if (typeof body.newPassword !== 'string' || body.newPassword.length < 4) {
          return send(res, 400, { error: 'newPassword kam se kam 4 character ka chahiye' });
        }
        u.passwordHash = hash(body.newPassword);
        await saveDb();
        return send(res, 200, { ok: true });
      }
      if (p === '/api/admin/delete-user' && req.method === 'POST') {
        // User ko pura hata do: uske posts, stories, bheje/paaye message,
        // aur dusro ki followers/following lists se uska naam bhi.
        const u = byName(body.username);
        if (!u) return send(res, 404, { error: 'user nahi mila' });
        const un = u.username;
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
        u.blocked = !!body.blocked; await saveDb();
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
    }
    send(res, 404, { error: 'route nahi mila' });
  } catch (e) {
    send(res, 500, { error: String(e && e.message || e) });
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
