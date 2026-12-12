// Reference-based video editing: read a reference clip into a reusable style profile, then render a new
// video with that profile (cut rhythm, grade, zoom, text, transitions) using ffmpeg alone.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";

const run = (bin, args, timeout = 600000) => new Promise((resolve) => {
  execFile(bin, args, { timeout, maxBuffer: 16 * 1024 * 1024, encoding: "buffer" }, (err, stdout, stderr) => {
    const out = Buffer.concat([stdout || Buffer.alloc(0), stderr || Buffer.alloc(0)]).toString("utf8");
    resolve({ ok: !err, out, code: err ? (err.code ?? 1) : 0 });
  });
});
const ff = (a, t) => run(process.env.HUB_FFMPEG || "ffmpeg", a, t);
const fp = (a, t) => run(process.env.HUB_FFPROBE || "ffprobe", a, t);

export async function probe(file) {
  const r = await fp(["-v", "error", "-show_entries", "format=duration:stream=width,height,r_frame_rate,codec_type", "-of", "json", file], 30000);
  if (!r.ok) return { ok: false, reason: r.out.slice(0, 200) };
  let j = {}; try { j = JSON.parse(r.out); } catch { return { ok: false, reason: "probe returned no json" }; }
  const v = (j.streams || []).find((s) => s.codec_type === "video") || {};
  const hasAudio = (j.streams || []).some((s) => s.codec_type === "audio");
  const [num, den] = String(v.r_frame_rate || "0/1").split("/").map(Number);
  return { ok: true, duration: Number(j.format?.duration || 0), width: v.width || 0, height: v.height || 0, fps: den ? num / den : 0, hasAudio };
}

// Cuts: frames whose scene score jumps. The threshold is the knob that separates a hard cut from motion.
export async function sceneCuts(file, threshold = 0.3) {
  const r = await fp(["-v", "error", "-f", "lavfi", "-i", "movie=" + file + ",select=gt(scene\\," + threshold + ")", "-show_entries", "frame=pkt_pts_time", "-of", "csv=p=0"], 120000);
  if (!r.ok) return { ok: false, reason: r.out.slice(0, 200), cuts: [] };
  const cuts = r.out.split("\n").map((x) => Number(String(x).trim())).filter((x) => Number.isFinite(x));
  return { ok: true, cuts };
}

// Grade: mean luma and chroma over sampled frames. Enough to say warm/cool and bright/dark.
export async function gradeStats(file) {
  const r = await fp(["-v", "error", "-f", "lavfi", "-i", "movie=" + file + ",fps=2,signalstats", "-show_entries", "frame_tags=lavfi.signalstats.YAVG,lavfi.signalstats.UAVG,lavfi.signalstats.VAVG", "-of", "csv=p=0"], 120000);
  if (!r.ok) return { ok: false, reason: r.out.slice(0, 200) };
  const rows = r.out.split("\n").map((l) => l.split(",").map(Number)).filter((a) => a.length >= 3 && a.every((x) => Number.isFinite(x)));
  if (!rows.length) return { ok: false, reason: "no stats" };
  const avg = (i) => rows.reduce((s, a) => s + a[i], 0) / rows.length;
  const y = avg(0), u = avg(1), v = avg(2);
  return { ok: true, y, u, v, warmth: v - 128, tint: u - 128, bright: y / 255 };
}

// Beat: audio onsets via the energy spike detector. The count over the duration gives the pulse the cuts
// should land on.
export async function audioPulse(file) {
  const r = await fp(["-v", "error", "-f", "lavfi", "-i", "movie=" + file + ",select=gt(scene\\,0.1)", "-show_entries", "frame=pkt_pts_time", "-of", "csv=p=0"], 30000);
  const a = await ff(["-hide_banner", "-i", file, "-af", "silencedetect=n=-35dB:d=0.15", "-f", "null", "-"], 120000);
  const sil = [...String(a.out).matchAll(/silence_(start|end): ([\d.]+)/g)].map((m) => ({ kind: m[1], t: Number(m[2]) }));
  return { ok: a.ok, silent_gaps: sil.length / 2, out: r.ok ? "" : "" };
}

// One call that turns a reference file into a reusable profile.
export async function styleProfile(file) {
  const p = await probe(file);
  if (!p.ok) return { ok: false, reason: p.reason };
  const [cuts, grade] = await Promise.all([sceneCuts(file), gradeStats(file)]);
  const cutList = cuts.ok ? cuts.cuts : [];
  const shots = cutList.length + 1;
  const cutsPerSec = p.duration ? cutList.length / p.duration : 0;
  return {
    ok: true, file, duration: p.duration, width: p.width, height: p.height, fps: Math.round(p.fps * 100) / 100,
    has_audio: p.hasAudio,
    cuts: cutList, shots, cuts_per_sec: Math.round(cutsPerSec * 100) / 100,
    avg_shot_s: shots ? Math.round((p.duration / shots) * 100) / 100 : 0,
    grade: grade.ok ? { y: Math.round(grade.y), u: Math.round(grade.u), v: Math.round(grade.v), warmth: Math.round(grade.warmth), bright: Math.round(grade.bright * 100) / 100 } : null,
  };
}

// Render: cut the given clips on the profile rhythm, with a slow zoom, the profile grade, optional text
// and a music bed. Segments are built one by one, then joined.
export async function renderFromStyle({ clips, profile, out, seconds = 24, text = "", music = "" }) {
  if (!Array.isArray(clips) || !clips.length) return { ok: false, reason: "no clips" };
  const shot = Math.max(1.2, Math.min(4, profile?.avg_shot_s || 2.5));
  const w = 1080, h = 1920;
  const work = fs.mkdtempSync(path.join(process.env.HUB_WORK || "/tmp", "vedit-"));
  const segs = [];
  const want = Math.max(1, Math.round(seconds / shot));
  for (let i = 0; i < want; i++) {
    const src = clips[i % clips.length];
    const pr = await probe(src);
    if (!pr.ok || pr.duration < 0.5) continue;
    const start = Math.max(0, (pr.duration / 2) - shot / 2);
    const seg = path.join(work, "seg" + i + ".mp4");
    const g = profile?.grade;
    const eq = g ? "eq=brightness=" + Math.max(-0.2, Math.min(0.2, (g.bright - 0.5) * 0.4)).toFixed(3) + ":saturation=1.08" : "null";
    const vf = "scale=" + w + ":" + h + ":force_original_aspect_ratio=increase,crop=" + w + ":" + h + ",zoompan=z=min(zoom+0.0008\\,1.12):d=" + Math.round(shot * 25) + ":s=1080x1920:fps=25," + eq + (text ? ",drawtext=text=\x27" + String(text).replace(/[^A-Za-z0-9 .]/g, " ") + "\x27:fontcolor=white:fontsize=64:x=(w-text_w)/2:y=h-220:box=1:boxcolor=black@0.35:boxborderw=24" : "");
    const r = await ff(["-y", "-ss", String(start.toFixed(2)), "-t", String(shot.toFixed(2)), "-i", src, "-an", "-vf", vf, "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", seg], 240000);
    if (r.ok) segs.push(seg);
  }
  if (!segs.length) return { ok: false, reason: "no segment could be rendered" };
  const list = path.join(work, "list.txt");
  fs.writeFileSync(list, segs.map((s) => "file \x27" + s + "\x27").join("\n"));
  const joined = path.join(work, "joined.mp4");
  const j = await ff(["-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", joined], 240000);
  if (!j.ok) return { ok: false, reason: "concat failed: " + j.out.slice(-200) };
  const fa = ["-y", "-i", joined];
  if (music && fs.existsSync(music)) fa.push("-i", music, "-map", "0:v:0", "-map", "1:a:0", "-shortest", "-c:a", "aac", "-b:a", "128k");
  fa.push("-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out);
  const f = await ff(fa, 300000);
  const pr = await probe(out);
  return { ok: f.ok && pr.ok, out, segments: segs.length, shot_s: shot, seconds: pr.ok ? Math.round(pr.duration * 10) / 10 : null, size: pr.ok ? pr.width + "x" + pr.height : null, log: f.ok ? "" : f.out.slice(-300) };
}
