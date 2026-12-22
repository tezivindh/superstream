import { CapacitorHttp } from "@capacitor/core";
import { search } from "../shared/search.mjs";
import { captions, identify, firstPlayable } from "../shared/captions.mjs";
import { storage, secureStorage, STORAGE_KEYS } from "../utils/storage";
import { isAndroid } from "./index";

export async function androidSearch(args) {
  return search(args,async url => {
    const {status,data} = await CapacitorHttp.get({url,connectTimeout:10000,readTimeout:15000,responseType:"json"});
    return {ok:status===200,status,json:async()=>data};
  });
}

const cache = new Map();
export async function findSubs(key, language) {
  const args = identify(key);
  const [wyzieApiKey,subdlApiKey] = await Promise.all([STORAGE_KEYS.WYZIE_API_KEY,STORAGE_KEYS.SUBDL_API_KEY].map(k=>secureStorage.get(k)));
  const provider = storage.get("subProvider");
  const preferred = language || storage.get("subtitleLang") || "en";
  const remembered = storage.get("subRemember") && storage.get("caption:"+key);
  let error;
  for (const languages of new Set([preferred, !language && storage.get("subSecondary")].filter(Boolean))) {
    const result = await window.electron.searchSubtitles({...args, languages, provider, wyzieApiKey, subdlApiKey});
    if (!result.ok) { error=result.error; continue; }
    const score = s => (s.file_name===remembered ? 100 : 0) + (s.language===languages ? 10 : 0) +
      (s.ai_translated || s.machine_translated ? 0 : 3) + Math.min(2,Math.log10(1+Number(s.download_count || 0)));
    return result.results.sort((a,b)=>score(b)-score(a));
  }
  throw Error(error || "No subtitles found");
}

export const label = s => [s.language,s.via_subdl?"SubDL":"Wyzie",s.file_name,s.release!==s.file_name && s.release,
  s.hearing_impaired && "HI",s.original_source].filter(Boolean).join(" · ");

export async function loadSub(key,row,save=true) {
  let bytes=cache.get(row.file_id);
  if (!bytes) {
    if (isAndroid) {
      const url = new URL(decodeURIComponent(row.file_id.split("_").slice(2).join("_")),"https://dl.subdl.com");
      if (url.protocol!=="https:" || !/(^|[.])(subdl[.]com|wyzie[.]io|wyzie[.]ru)$/.test(url.hostname)) throw Error("Untrusted subtitle source");
      const res=await CapacitorHttp.get({url:url.href,responseType:"arraybuffer",readTimeout:15000,connectTimeout:10000});
      if (res.status!==200) throw Error("Subtitle download failed");
      bytes=Uint8Array.from(atob(res.data),c=>c.charCodeAt(0));
    } else bytes=await window.electron.subtitleBytes(row.file_id);
  }
  const track=localSub(bytes,row.file_name,row.language);
  if (cache.size>=6) cache.delete(cache.keys().next().value);
  cache.set(row.file_id,bytes);
  if (save && storage.get("subRemember")) storage.set("caption:"+key,row.file_name);
  return track;
}

export function localSub(bytes,label,lang="") {
  return {cmd:"captions",label,lang,vtt:captions(bytes,Number(storage.get("subDelay"))||0)};
}

export async function automatic(key,send,active) {
  if (!storage.get("subSearch")) return;
  const rows=await findSubs(key);
  if (!active() || !storage.get("subFetch")) return;
  const enable=storage.get("subAuto");
  const cmd=await firstPlayable(rows,row=>loadSub(key,row,enable),active);
  if (cmd && enable && active()) await send(cmd);
}
