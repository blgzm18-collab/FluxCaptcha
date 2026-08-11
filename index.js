/**
 * Fluxer captcha bot — simplified, robust version
 *
 * Key changes vs earlier iterations:
 * - Avoids relying on guild.fetchRoles() / guild.fetchRole() which may be absent in some Fluxer builds.
 * - Persists Verified role id to disk so restarts don't lose it.
 * - !vsetup creates and persists a Verified role (admin only).
 * - !verify creates a captcha session and DMs the user.
 * - DM reply handler assigns the persisted role id directly via member.roles.add(storedId).
 * - All role operations use defensive try/catch and clear, actionable error messages.
 *
 * Usage:
 * - Set FLUXER_BOT_TOKEN in .env
 * - node CaptchFlux.js
 * - Admin: run !vsetup in the server to create/persist the Verified role
 * - User: run !verify in the server, check DM, reply with captcha text
 */

import dotenv from "dotenv";
dotenv.config();

import fs from "fs";
import { Client, Events, PermissionFlags } from "@fluxerjs/core";
import { createCanvas } from "@napi-rs/canvas";

const FLUX_TOKEN = process.env.FLUXER_BOT_TOKEN;
if (!FLUX_TOKEN) {
  console.error("Missing FLUXER_BOT_TOKEN in environment.");
  process.exit(1);
}

const client = new Client();

// Persistence
const ROLE_STORE = "./verified_roles.json";
const guildVerifiedRoleIds = new Map();

function loadPersistedRoles() {
  try {
    if (fs.existsSync(ROLE_STORE)) {
      const raw = fs.readFileSync(ROLE_STORE, "utf8");
      const obj = JSON.parse(raw || "{}");
      for (const [k, v] of Object.entries(obj)) guildVerifiedRoleIds.set(k, v);
      console.log("Loaded persisted verified role ids:", Object.keys(obj).length);
    }
  } catch (e) {
    console.log("Failed to load persisted role ids:", e);
  }
}

function persistRoleMap() {
  try {
    const obj = Object.fromEntries(guildVerifiedRoleIds);
    fs.writeFileSync(ROLE_STORE, JSON.stringify(obj, null, 2), "utf8");
    console.log("Persisted verified role ids");
  } catch (e) {
    console.log("Failed to persist role ids:", e);
  }
}

loadPersistedRoles();

// Captcha sessions
const captchaSessions = new Map(); // userId -> { text, guildId, expiresAt }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function generateCaptchaText(length = 6) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < length; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function generateCaptchaImage(text) {
  const width = 360;
  const height = 140;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");

  // Background
  ctx.fillStyle = "#f6f6f8";
  ctx.fillRect(0, 0, width, height);

  // Add subtle textured background rectangles
  for (let i = 0; i < 6; i++) {
    ctx.fillStyle = `rgba(${30 + Math.floor(Math.random()*40)}, ${30 + Math.floor(Math.random()*40)}, ${30 + Math.floor(Math.random()*40)}, ${0.02 + Math.random()*0.06})`;
    const rw = 40 + Math.random() * 120;
    const rh = 20 + Math.random() * 60;
    ctx.fillRect(Math.random() * width, Math.random() * height, rw, rh);
  }

  // Noise lines and arcs (foreground)
  for (let i = 0; i < 10; i++) {
    ctx.strokeStyle = `rgba(0,0,0,${0.04 + Math.random() * 0.12})`;
    ctx.lineWidth = 1 + Math.random() * 2;
    ctx.beginPath();
    const x1 = Math.random() * width;
    const y1 = Math.random() * height;
    const x2 = Math.random() * width;
    const y2 = Math.random() * height;
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo((x1 + x2) / 2 + Math.random()*40 - 20, (y1 + y2) / 2 + Math.random()*40 - 20, x2, y2);
    ctx.stroke();
  }

  // Draw many small speckles
  for (let i = 0; i < 800; i++) {
    ctx.fillStyle = `rgba(0,0,0,${0.02 + Math.random() * 0.08})`;
    const sx = Math.random() * width;
    const sy = Math.random() * height;
    ctx.fillRect(sx, sy, Math.random() < 0.6 ? 1 : 2, Math.random() < 0.9 ? 1 : 2);
  }

  // Per-character rendering with transforms
  const chars = text.split("");
  const baseX = 28;
  let x = baseX;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];

    // Random font size and style
    const fontSize = 36 + Math.floor(Math.random() * 18);
    const weight = Math.random() < 0.5 ? "700" : "600";
    const fontFamily = Math.random() < 0.5 ? "Sans" : "Serif";
    ctx.font = `${weight} ${fontSize}px ${fontFamily}`;

    // Save and apply transform: translate -> rotate -> shear -> scale
    ctx.save();

    // Slight vertical jitter
    const y = 70 + (Math.random() - 0.5) * 18;

    // Random rotation and shear
    const angle = (Math.random() - 0.5) * 0.6; // radians
    const shearX = (Math.random() - 0.5) * 0.4;
    const shearY = (Math.random() - 0.5) * 0.15;
    const scaleX = 0.9 + Math.random() * 0.3;
    const scaleY = 0.9 + Math.random() * 0.25;

    // Move origin to char position
    ctx.translate(x, y);
    // apply rotation
    ctx.rotate(angle);
    // apply shear and scale via setTransform multiplication
    ctx.transform(scaleX, shearY, shearX, scaleY, 0, 0);

    // Fill style with slight gradient per char
    const grad = ctx.createLinearGradient(-10, -10, 40, 40);
    grad.addColorStop(0, `rgba(10,10,10,${0.9 - Math.random()*0.15})`);
    grad.addColorStop(1, `rgba(40,40,40,${0.7 - Math.random()*0.2})`);
    ctx.fillStyle = grad;

    // Draw the character (slightly overlapping next)
    ctx.fillText(ch, 0, 0);

    // Add a faint inner stroke to break OCR edges
    ctx.lineWidth = 0.8;
    ctx.strokeStyle = `rgba(255,255,255,${0.02 + Math.random()*0.06})`;
    ctx.strokeText(ch, 0, 0);

    ctx.restore();

    // Advance x with random kerning and overlap
    x += fontSize * (0.55 + Math.random() * 0.18);
    x -= Math.random() * 6; // slight overlap
  }

  // Overlay a few thicker obfuscation strokes
  for (let i = 0; i < 3; i++) {
    ctx.strokeStyle = `rgba(0,0,0,${0.08 + Math.random() * 0.18})`;
    ctx.lineWidth = 2 + Math.random() * 3;
    ctx.beginPath();
    ctx.moveTo(Math.random() * width, Math.random() * height);
    ctx.bezierCurveTo(Math.random() * width, Math.random() * height, Math.random() * width, Math.random() * height, Math.random() * width, Math.random() * height);
    ctx.stroke();
  }

  // Simple sine-wave pixel displacement (column-wise)
  // Read image data and draw displaced columns to a new canvas
  const src = ctx.getImageData(0, 0, width, height);
  const dstCanvas = createCanvas(width, height);
  const dctx = dstCanvas.getContext("2d");
  const dst = dctx.createImageData(width, height);

  const amplitude = 2 + Math.random() * 2;
  const frequency = 0.04 + Math.random() * 0.02;

  for (let col = 0; col < width; col++) {
    const offset = Math.floor(Math.sin(col * frequency + Math.random() * 6) * amplitude);
    for (let row = 0; row < height; row++) {
      const srcRow = row;
      const srcCol = col;
      const dstRow = row + offset;
      const dstCol = col;
      if (dstRow < 0 || dstRow >= height) continue;
      const sIdx = (srcRow * width + srcCol) * 4;
      const dIdx = (dstRow * width + dstCol) * 4;
      dst.data[dIdx] = src.data[sIdx];
      dst.data[dIdx + 1] = src.data[sIdx + 1];
      dst.data[dIdx + 2] = src.data[sIdx + 2];
      dst.data[dIdx + 3] = src.data[sIdx + 3];
    }
  }
  dctx.putImageData(dst, 0, 0);

  // Final subtle vignette to reduce clean edges
  dctx.fillStyle = "rgba(255,255,255,0.02)";
  dctx.fillRect(0, 0, width, height);

  return dstCanvas.toBuffer("image/png");
}

async function resolveGuildById(guildId) {
  if (!guildId) return null;
  let guild = client.guilds.get(guildId) ?? client.guilds.resolve(guildId) ?? client.guilds.cache.get(guildId);
  if (!guild && typeof client.guilds.fetch === "function") {
    try {
      guild = await client.guilds.fetch(guildId).catch(() => null);
    } catch {
      guild = null;
    }
  }
  return guild ?? null;
}

function debugRoleState(guild) {
  try {
    console.log("DEBUG: stored role id for guild:", guild.id, "=>", guildVerifiedRoleIds.get(guild.id) ?? "none");
    if (guild.roles && guild.roles.cache) {
      console.log("DEBUG: roles.cache size:", guild.roles.cache.size);
      console.log("DEBUG: roles in cache:", guild.roles.cache.map(r => `${r.name}:${r.id}`).slice(0,50).join(", "));
    } else {
      console.log("DEBUG: roles.cache is empty or undefined");
    }
  } catch (e) {
    console.log("DEBUG: debugRoleState error:", e);
  }
}

// Ready: best-effort prefetch for persisted guilds (safe feature-detection)
client.on(Events.Ready, async () => {
  console.log("Ready event fired. Bot is connected.");
  console.log("Cached guild count:", client.guilds.cache.size);

  for (const [gid] of guildVerifiedRoleIds.entries()) {
    try {
      let guild = client.guilds.get(gid) ?? client.guilds.resolve(gid) ?? client.guilds.cache.get(gid);
      if (!guild && typeof client.guilds.fetch === "function") {
        guild = await client.guilds.fetch(gid).catch(() => null);
      }
      if (!guild) {
        console.log(`Prefetch: guild ${gid} not available (bot not a member or fetch failed).`);
        continue;
      }

      // Try to populate roles cache using any available method
      if (typeof guild.fetchRoles === "function") {
        await guild.fetchRoles().catch(() => null);
      } else if (guild.roles && typeof guild.roles.fetch === "function") {
        await guild.roles.fetch().catch(() => null);
      } else if (typeof client.guilds.fetch === "function") {
        await client.guilds.fetch(gid, { force: true }).catch(() => null);
      }

      // Try to check persisted role via available APIs (best-effort)
      let roleFound = null;
      if (typeof guild.fetchRole === "function") {
        roleFound = await guild.fetchRole(guildVerifiedRoleIds.get(gid)).catch(() => null);
      }
      if (!roleFound && guild.roles && guild.roles.cache) {
        roleFound = guild.roles.cache.get(guildVerifiedRoleIds.get(gid)) ?? guild.roles.cache.find(r => r.id === guildVerifiedRoleIds.get(gid));
      }

      console.log(`Prefetch: guild ${gid} persisted role check:`, roleFound ? `${roleFound.name}:${roleFound.id}` : "not found");
      console.log(`Prefetch complete for persisted guild ${gid} (roles cache size: ${guild.roles?.cache?.size ?? 0})`);
    } catch (err) {
      console.log("Ready prefetch error for persisted guild", gid, err);
    }
  }

  // Best-effort: prefetch roles for any cached guilds
  for (const [gid, guild] of client.guilds.cache.entries()) {
    try {
      if (typeof guild.fetchRoles === "function") {
        await guild.fetchRoles().catch(() => null);
      } else if (guild.roles && typeof guild.roles.fetch === "function") {
        await guild.roles.fetch().catch(() => null);
      }
      console.log(`Prefetched roles for cached guild ${gid} (cache size: ${guild.roles?.cache?.size ?? 0})`);
    } catch (e) {
      console.log("Error prefetching roles for cached guild", gid, e);
    }
  }

  console.log("Ready prefetch finished.");
});

// Single MessageCreate handler: commands in guilds and DM replies
client.on(Events.MessageCreate, async (msg) => {
  try {
    if (msg.author.bot) return;
    const content = (msg.content || "").trim();

    // Guild commands
    if (msg.guild) {
      // Admin: !vsetup
      if (content === "!vsetup") {
        const guild = msg.guild;
        const caller = guild.members.get(msg.author.id) ?? await guild.fetchMember(msg.author.id).catch(() => null);
        if (!caller) {
          await msg.reply("⚠️ Could not fetch your member data.");
          return;
        }
        if (!caller.permissions.has(PermissionFlags.Administrator)) {
          await msg.reply("🚫 Only Administrators can use this command.");
          return;
        }

        // Try DM admin first
        let dmOk = true;
        try {
          await msg.author.send("🧩 Verification Setup started. I will create a `Verified` role and a `verify` channel only if they do not already exist. I'll report progress here in DM.");
        } catch (err) {
          dmOk = false;
          console.log("vsetup: failed to DM admin:", err);
          await msg.reply("⚠️ I couldn't DM you. I'll continue setup and post progress here.");
        }

        try { await msg.reply("🔧 Setup started. Check your DMs or this channel for progress."); } catch {}

        // Debug state
        debugRoleState(guild);

        // If we already have a stored id, try to validate it quickly (best-effort)
        const storedId = guildVerifiedRoleIds.get(guild.id);
        if (storedId) {
          // If the role exists in cache, report it; otherwise we'll still allow admin to recreate
          let found = null;
          if (guild.roles && guild.roles.cache) {
            found = guild.roles.cache.get(storedId) ?? guild.roles.cache.find(r => r.id === storedId);
          }
          if (found) {
            const notice = `ℹ️ Verified role already exists: **${found.name}** (${found.id})`;
            if (dmOk) await msg.author.send(notice).catch(() => null); else await msg.reply(notice).catch(() => null);
            // ensure persisted map has it
            guildVerifiedRoleIds.set(guild.id, storedId);
            persistRoleMap();
          } else {
            // Role not found in cache — allow admin to recreate to ensure a working id
            const notice = "⚠️ A persisted Verified role id exists but the role couldn't be found in the server. Running setup will create a new Verified role and persist its id.";
            if (dmOk) await msg.author.send(notice).catch(() => null); else await msg.reply(notice).catch(() => null);
          }
        }

        // Create role (admin chooses to run setup again)
        // We always attempt to create a Verified role when admin runs !vsetup to guarantee a working id
        try {
          const created = await guild.createRole({
            name: "Verified",
            color: 0x00FF00,
            reason: "Auto-setup verification role"
          });
          guildVerifiedRoleIds.set(guild.id, created.id);
          persistRoleMap();
          const notice = `✅ Created role: **${created.name}** (${created.id}) and persisted id.`;
          if (dmOk) await msg.author.send(notice).catch(() => null); else await msg.reply(notice).catch(() => null);
          debugRoleState(guild);
        } catch (err) {
          console.log("Role creation error:", err);
          const notice = "⚠️ I couldn't create the Verified role. Ensure I have Manage Roles and my role is above the Verified role.";
          if (dmOk) await msg.author.send(notice).catch(() => null); else await msg.reply(notice).catch(() => null);
        }

        // Create verify channel if missing (best-effort)
        try {
          let verifyChannel = (guild.channels && guild.channels.cache)
            ? guild.channels.cache.find(c => c.type === 0 && c.name && c.name.toLowerCase().includes("verify"))
            : null;
          if (!verifyChannel) {
            verifyChannel = await guild.createChannel({ type: 0, name: "verify" });
            await msg.reply(`✅ Created channel: #${verifyChannel.name}`);
          } else {
            await msg.reply(`ℹ️ Verify channel already exists: #${verifyChannel.name}`);
          }
        } catch (err) {
          console.log("Channel creation error:", err);
          await msg.reply("⚠️ I couldn't create the verify channel. Ensure I have Manage Channels permission.");
        }

        return;
      }

      // User: !verify
      if (content === "!verify") {
        const guild = msg.guild ?? await resolveGuildById(msg.guildId);
        if (!guild) {
          await msg.reply("⚠️ This command only works inside a server.");
          return;
        }

        debugRoleState(guild);

        const member = await guild.fetchMember(msg.author.id).catch(() => null);
        if (!member) {
          await msg.reply("⚠️ Could not fetch your member data.");
          return;
        }

        // Use persisted id directly
        const storedRoleId = guildVerifiedRoleIds.get(guild.id);
        if (!storedRoleId) {
          await msg.reply("⚠️ Verified role missing. Ask an admin to run `!vsetup`.");
          return;
        }

        // If member.roles.cache exists, check quickly
        if (member.roles && member.roles.cache && member.roles.cache.has(storedRoleId)) {
          await msg.reply("✅ You are already verified.");
          return;
        }

        // Create captcha session
        const captchaText = generateCaptchaText();
        const captchaImage = generateCaptchaImage(captchaText);

        captchaSessions.set(msg.author.id, {
          text: captchaText,
          guildId: guild.id,
          expiresAt: Date.now() + 5 * 60 * 1000
        });

        console.log(`CAPTCHA: created session for user=${msg.author.id} guild=${guild.id} text=${captchaText}`);

        try {
          await msg.author.send({
            content: "🧩 **Solve this CAPTCHA to verify.**\nReply with the exact text (case-insensitive).",
            files: [{ data: captchaImage, name: "captcha.png" }]
          });
          await msg.reply("📨 Check your DMs to complete verification.");
        } catch (err) {
          console.log("Failed to DM user for verify:", err);
          captchaSessions.delete(msg.author.id);
          await msg.reply("⚠️ I couldn't DM you. Please enable DMs and try again.");
        }

        return;
      }

      // ignore other guild messages
      return;
    }

    // DM messages: captcha replies
    const session = captchaSessions.get(msg.author.id);
    if (!session) return;

    // Expiry
    if (session.expiresAt && Date.now() > session.expiresAt) {
      captchaSessions.delete(msg.author.id);
      try { await msg.reply("⏳ Your verification session expired. Run `!verify` again in the server."); } catch {}
      return;
    }

    const userAnswer = (msg.content || "").trim().toUpperCase();
    const expected = session.text.toUpperCase();

    if (userAnswer !== expected) {
      // Wrong answer: rotate captcha
      const newText = generateCaptchaText();
      const newImage = generateCaptchaImage(newText);
      session.text = newText;
      session.expiresAt = Date.now() + 5 * 60 * 1000;
      captchaSessions.set(msg.author.id, session);
      console.log(`CAPTCHA: wrong answer for user=${msg.author.id}, rotating to ${newText}`);
      try {
        await msg.reply({
          content: "❌ Incorrect. Try again:",
          files: [{ attachment: newImage, name: "captcha.png" }]
        });
      } catch (err) {
        console.log("Failed to send retry captcha:", err);
      }
      return;
    }

    // Correct answer: assign role by persisted id (do not rely on cache)
    captchaSessions.delete(msg.author.id);
    console.log(`CAPTCHA: correct answer for user=${msg.author.id}, assigning role in guild=${session.guildId}`);

    const guild = await resolveGuildById(session.guildId);
    if (!guild) {
      return msg.reply("⚠️ I couldn't find the server where you started verification. Ask an admin to run `!vsetup`.");
    }

    const storedRoleId = guildVerifiedRoleIds.get(guild.id);
    if (!storedRoleId) {
      return msg.reply("⚠️ Verified role is missing in the server. Ask an admin to run `!vsetup`.");
    }

    const member = await guild.fetchMember(msg.author.id).catch(() => null);
    if (!member) {
      return msg.reply("⚠️ Could not find your member entry in the server.");
    }

    // Final safety: check bot member and role position if possible
    const me = guild.members.me ?? await guild.members.fetchMe().catch(() => null);
    if (!me) {
      // still attempt to add role; if it fails we'll report the error
      console.log("Warning: could not fetch bot guild member entry before assigning role.");
    } else {
      // If we can inspect positions, ensure bot's highest role is above the Verified role (best-effort)
      try {
        const verifiedRoleObj = (guild.roles && guild.roles.cache) ? (guild.roles.cache.get(storedRoleId) ?? guild.roles.cache.find(r => r.id === storedRoleId)) : null;
        if (verifiedRoleObj && verifiedRoleObj.position >= (me.roles?.highest?.position ?? -1)) {
          return msg.reply("⚠️ I cannot assign the Verified role because my role is not high enough. Move my role above the Verified role and try again.");
        }
      } catch (e) {
        // ignore and proceed to attempt assignment
      }
    }

    // Attempt to add the role by id directly
    try {
      await member.roles.add(storedRoleId);
      await msg.reply("🎉 Correct! You are now verified.");
      console.log(`CAPTCHA: role assigned to user=${msg.author.id} in guild=${guild.id}`);
    } catch (err) {
      console.log("Assign role error:", err);
      // Inspect error message to provide actionable guidance
      const errMsg = (err && err.message) ? err.message.toLowerCase() : "";
      if (errMsg.includes("unknown role") || errMsg.includes("role not found") || errMsg.includes("404")) {
        await msg.reply("⚠️ I couldn't assign your role because the Verified role id appears invalid or the role was deleted. Ask an admin to run `!vsetup` to recreate it.");
      } else if (errMsg.includes("missing permissions") || errMsg.includes("insufficient permission")) {
        await msg.reply("⚠️ I couldn't assign your role due to missing permissions. Ensure I have Manage Roles and my role is above the Verified role.");
      } else {
        await msg.reply("⚠️ I couldn't assign your role. Check the bot console for details.");
      }
    }

  } catch (err) {
    console.log("MessageCreate handler error:", err);
  }
});

// Cleanup expired sessions
setInterval(() => {
  const now = Date.now();
  for (const [userId, session] of captchaSessions.entries()) {
    if (session.expiresAt && now > session.expiresAt) {
      captchaSessions.delete(userId);
    }
  }
}, 60_000);

// Login
client.on(Events.Ready, () => {
  // already logged in above; this is kept for compatibility
});
(async () => {
  try {
    await client.login(FLUX_TOKEN);
  } catch (err) {
    console.log("Login error:", err);
    process.exit(1);
  }
})();
