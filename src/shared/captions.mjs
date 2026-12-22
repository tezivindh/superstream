import { unzipSync } from "fflate";

export async function firstPlayable(rows, load, active) {
  let error;
  for (const row of rows.slice(0, 3)) {
    if (!active()) return;
    try { return await load(row); }
    catch (e) { error = e; }
  }
  throw error || Error("No subtitles found");
}

export function identify(key) {
  const m = /^(movie|tv)_(\d+)(?:_s(\d+)e(\d+))?$/.exec(key);
  if (!m || (m[1] === "tv") !== !!m[3]) throw Error("Select a movie or episode first");
  return {mediaType:m[1],tmdbId:m[2],season:m[3],episode:m[4]};
}

export function captions(bytes, delay = 0) {
  if (!bytes?.length || bytes.length > 10485760) throw Error("Invalid subtitle file size");
  if (bytes[0] === 80 && bytes[1] === 75) {
    let selected = false;
    const files = unzipSync(bytes,{filter:f => {
      if (selected || f.originalSize > 4000000 || !/\.(srt|vtt|ass|ssa)$/i.test(f.name)) return false;
      return selected = true;
    }});
    bytes = Object.values(files)[0];
    if (!bytes) throw Error("No supported subtitle in the archive");
  }
  const encoding = bytes[0]===255 ? "utf-16le" : bytes[0]===254 ? "utf-16be" : "utf-8";
  let text;
  try { text = new TextDecoder(encoding,{fatal:true}).decode(bytes); }
  catch { text = new TextDecoder("windows-1252").decode(bytes); }
  const stamp = raw => {
    const seconds = raw.replace(",",".").split(":").reduce((sum,n)=>sum*60+Number(n),0);
    if (!Number.isFinite(seconds) || seconds>86400) throw Error("Invalid subtitle timestamp");
    return new Date(Math.max(0,seconds+delay)*1000).toISOString().slice(11,23);
  };
  const lines = text.replace(/\r/g,"").split("\n");
  const cues = [];
  for(let i=0;i<lines.length;i++) {
    const line = lines[i];
    if (/^Dialogue:/i.test(line)) {
      const cols = line.split(",");
      if (cols.length>=10) cues.push(stamp(cols[1])+" --> "+stamp(cols[2])+"\n"+
        cols.slice(9).join(",").replace(/\{[^}]*\}/g,"").replace(/\\N/gi,"\n"));
      continue;
    }
    const match = /^\s*([\d:.,]+)\s*-->\s*([\d:.,]+)/.exec(line);
    if (!match) continue;
    const body = [];
    while (lines[i+1]?.trim()) body.push(lines[++i]);
    if (body.length) cues.push(stamp(match[1])+" --> "+stamp(match[2])+"\n"+body.join("\n"));
  }
  if (!cues.length) throw Error("No readable SRT, WebVTT or ASS cues");
  return "WEBVTT\n\n"+cues.join("\n\n")+"\n";
}
