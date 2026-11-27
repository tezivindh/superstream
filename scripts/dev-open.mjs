// Dev helper: open a title by search from the app UI. Usage: node scripts/dev-open.mjs "Inception" [play]
const [q, play] = process.argv.slice(2);
const js = `(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms));
 document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
 window.dispatchEvent(new KeyboardEvent('keydown',{key:'f',ctrlKey:true}));await w(800);
 const i=document.querySelector('.search-box input');const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
 set.call(i,${JSON.stringify(q)});i.dispatchEvent(new Event('input',{bubbles:true}));await w(4000);
 const hit=[...document.querySelectorAll('.search-box *')].filter(e=>e.children.length<6&&e.textContent.includes(${JSON.stringify(q)})&&getComputedStyle(e).cursor==='pointer')[0];
 if(!hit)return 'no result';hit.click();await w(4000);
 ${play ? `const b=[...document.querySelectorAll('button')].find(b=>/^(Play|Restart|Resume|Continue)/.test(b.innerText.trim()));if(!b)return 'no play button';b.click();return 'playing: '+b.innerText.trim();` : "return document.body.innerText.slice(0,80);"}})()`;
process.argv = [process.argv[0], "cdp", "eval", js];
await import("./cdp.mjs");
