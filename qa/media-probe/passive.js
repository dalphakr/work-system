const body = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
const url = URL.createObjectURL(new Blob([body], { type: mime }));
const results = {};
const players = [];
const observe = (key, configure) => {
    const element = document.createElement("audio");
    const trace = { play: 0, metadata: 0, length: null };
    element.addEventListener("play", () => trace.play++);
    element.addEventListener("loadedmetadata", () => trace.metadata++);
    configure(element);
    players.push(element);
    results[key] = trace;
};
observe("controls", a => { a.controls=true; a.preload="metadata"; a.src=url; document.body.append(a); });
observe("load", a => { a.preload="metadata"; document.body.append(a); a.src=url; a.load(); });
observe("preload", a => { a.preload="auto"; a.src=url; a.load(); });
observe("inline", a => { a.preload="metadata"; a.src="data:"+mime+";base64,"+payload; a.load(); });
if (mime==="audio/wav") {
    const bytes=104857600;
    const header=body.slice(0,44);
    const wav=new DataView(header.buffer);
    wav.setUint32(4,bytes-8,true);
    wav.setUint32(24,8000,true);
    wav.setUint32(28,16000,true);
    wav.setUint32(40,bytes-44,true);
    const url=URL.createObjectURL(new Blob([header,new Uint8Array(bytes-44)],{type:mime}));
    observe("large",a=>{a.controls=true;a.preload="metadata";a.src=url;document.body.append(a)});
}
await new Promise(r=>setTimeout(r,8500));
for (const [i,record] of Object.values(results).entries()) {
    const media = players[i];
    record.length = Number.isFinite(media.duration) ? media.duration : null;
    record.error = media.error?.code ?? null;
    record.readiness = media.readyState;
    record.paused = media.paused;
    media.removeAttribute("src");
    media.remove();
}
URL.revokeObjectURL(url);
return results;
