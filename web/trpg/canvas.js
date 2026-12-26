function mountCanvas(root, parser, api, exporter, sample = null) {
  const host = root.shadowRoot || root.attachShadow({ mode: "open" });
  host.innerHTML = `<style>
  :host{--ink:#172e43;--muted:#536b7b;--line:#dbe5ed;--blue:#096b9a;display:block;color:var(--ink);font:15px/1.65 "Noto Sans TC","Microsoft JhengHei",sans-serif}
  *{box-sizing:border-box}h2,h3,p{margin:0}h2{font-size:19px;letter-spacing:.04em}h3{font-size:18px}
  button,input,textarea{font:inherit;color:inherit}button{cursor:pointer;font-size:14px;padding:7px 13px;border:1px solid #ccdce7;border-radius:9px;background:white;line-height:1.55}
  button:hover{background:#eef8fd;border-color:#65abca}button:disabled{cursor:wait;opacity:.58}button:focus-visible,input:focus-visible,textarea:focus-visible{outline:3px solid #45b5d9;outline-offset:2px}
  .accent{background:#075e85;border-color:#075e85;color:white;font-weight:600}.accent:hover{background:#064c70}
  .row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.between{justify-content:space-between}
  .tray{margin:0 0 18px}.status{color:var(--muted);font-size:14px;min-height:1.65em;overflow-wrap:anywhere}.err{color:#ab392b}
  .grid{display:grid;grid-template-columns:minmax(0,10fr) minmax(0,12fr);gap:20px;align-items:start}
  section{background:white;border:1px solid var(--line);border-radius:17px;box-shadow:0 5px 22px #19426709;min-width:0;padding:21px}
  .cap{display:flex;gap:12px;align-items:center}.num{color:#1378a6;font-size:12px;letter-spacing:2px;font-weight:700}
  .name,textarea{outline:none;border-radius:9px;padding:12px;border:1px solid var(--line);display:block;width:100%;background:#f7fafc}
  .name{margin:16px 0 10px;background:#fff;font-weight:600;font-size:17px}
  textarea{resize:vertical;font:14px/1.92 ui-monospace,"Microsoft JhengHei",monospace;min-height:215px;height:clamp(270px,38vh,480px);white-space:pre-wrap}
  .hint{font-size:13px;color:var(--muted);margin:7px 0 14px}.flags{margin:9px 0 17px}.flags label{font-size:13px;display:flex;align-items:center;border-radius:7px;gap:5px;padding:6px 9px;background:#f0f5f8;cursor:pointer}
  input[type=checkbox]{accent-color:var(--blue);margin:0}.flags label:has(input:checked){color:#075471;background:#e4f5f8}
  .scroll{min-height:370px;max-height:clamp(470px,62vh,880px);overflow:auto;margin:14px -6px;padding:0 6px;scrollbar-gutter:stable;overscroll-behavior:contain}
  .empty{text-align:center;padding:88px 18px;color:var(--muted)}.empty div{font:35px Georgia;color:#0c769a;margin-bottom:18px}
  article{padding:14px 0;border-top:1px solid #eaf0f4;overflow-wrap:anywhere}.line{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:5px}
  time,.tag{color:var(--muted);font-size:12px}.tag{background:#edf2f7;border-radius:5px;padding:1px 6px}
  time{margin-left:auto;font-variant-numeric:tabular-nums}.initial{border-radius:50%;color:#fff;width:30px;height:30px;display:inline-grid;place-items:center;font-weight:bold}
  .copy{white-space:pre-wrap;line-height:1.85}.line+.copy{padding-left:40px}.chapter{margin:6px 0 8px;padding:10px 12px;border-radius:7px;background:#eef6fa;color:#125579}
  .bookmark{color:#87521b;background:#fff6df;border:0;border-left:3px solid #dcad5b;padding:8px 13px;margin:6px 0}
  .ooc{color:#657380}.dice .tag,.roll{color:#a14b22;background:#fff0dd}.narration{color:#166451}code{background:#f3f0fa;border-radius:4px;padding:2px}
  .pic{display:block;margin:8px 0 0;padding:0;border:0;width:100%;background:#f6f8fa;border-radius:8px;cursor:zoom-in;overflow:hidden}
  img{max-width:100%;display:block;object-fit:contain;margin:auto;max-height:330px}.note{color:#80571b;font-size:14px;overflow-wrap:anywhere}
  dialog{padding:12px;border:0;border-radius:14px;max-width:94vw;max-height:94vh;background:#112837;color:white}
  dialog::backdrop{background:#0c1727c9}dialog img{max-height:78vh;max-width:min(88vw,1400px);margin-top:12px}dialog button{background:#233e54}
  .foot{padding-top:14px;border-top:1px solid var(--line)}[hidden]{display:none!important}
  @media(max-width:850px){.grid{grid-template-columns:minmax(0,1fr)}section{padding:15px}.line+.copy{padding-left:0}.scroll{min-height:220px}.empty{padding:38px 0}textarea{height:250px}}
  </style>
  <div class="row between tray">
    <div class="row"><button id="import" class="accent">匯入團錄</button><input id="file" type="file" accept=".json,.txt,application/json,text/plain" hidden>
    <button id="legacy">匯入舊連結</button><button id="sample" hidden>試讀《午夜列車》</button><button id="retry" hidden>重新載入</button></div>
    <p id="status" class="status" role="status">可匯入 .trpg.json 或 TXT，也可以直接貼上文字。</p>
  </div>
  <section id="legacyPanel" class="tray" hidden>
    <label for="legacyUrl">貼上含有 data= 的舊日誌連結</label>
    <input type="text" id="legacyUrl" class="name" autocomplete="off" spellcheck="false" placeholder="https://…/#/log/…?data=…">
    <div class="row"><button class="accent" id="decode">在本機讀取</button><button id="dismiss">取消</button>
    <span class="status">只解碼網址中的文字，不會連線至原網站。</span></div>
  </section>
  <div class="grid">
    <section><div class="row between"><div class="cap"><span class="num">01</span><h2>輸入神話日誌</h2></div><button id="clear">清空</button></div>
      <input id="name" class="name" maxlength="150" placeholder="團錄名稱" aria-label="團錄名稱">
      <textarea id="text" spellcheck="false" placeholder="[23:58:00] 守秘人：&#10;列車停在一座沒有站名的月台。&#10;&#10;[23:58:10] 林夏：&#10;「有人在嗎？」" aria-label="輸入神話日誌"></textarea>
      <p class="hint">移動「[圖片:編號]」即可調整插圖位置。外部圖片需逐張允許載入。</p>
      <strong>格式化選項</strong><div class="row flags" id="flags"></div>
      <div class="row between"><button class="accent" id="format">更新預覽</button><span class="status" id="size"></span></div>
    </section>
    <section id="read"><div class="row between"><div class="cap"><span class="num">02</span><h2>團錄預覽</h2></div><button id="show">隱藏圖片</button></div>
      <div class="scroll" id="out" tabindex="0" aria-label="預覽內容"></div>
      <div class="row foot" id="tools"><button id="docx" class="accent">匯出 Word</button><button id="html">離線 HTML</button><button id="txt">TXT</button><button id="copy">複製文字</button></div>
      <p id="feedback" role="status" class="status"></p>
    </section>
  </div>
  <dialog id="dialog" aria-label="檢視圖片"><div class="row between"><span id="caption"></span><button id="close">關閉　×</button></div><img id="large" alt=""></dialog>`;
  const el = id => host.getElementById(id);
  const editor = el("text"), output = el("out"), title = el("name"), dialog = el("dialog");
  const node = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text !== undefined) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  const flags = {};
  for (const [key,label] of Object.entries({online:"線上圖片",framework:"框架代碼",ooc:"場外發言",time:"發言時間",dice:"骰子指令"})) {
    const wrapper = node("label");
    const box = node("input");
    box.type = "checkbox"; box.checked = true;
    flags[key] = box;
    box.onchange = render;
    wrapper.append(box,label); el("flags").append(wrapper);
  }
  const options = () => Object.fromEntries(Object.entries(flags).map(([id,box]) => [id,box.checked]));
  let assets = {}, context, show = true, version = 0, epoch = 0, draw = 0, timer, dirty = false;
  const revealed = new Set(), allowed = new Set(), cache = new Map(), urls = new Set();
  const status = (message, error = false, dest = "status") => {
    el(dest).textContent = message;
    el(dest).classList.toggle("err", error);
  };
  const askReplace = () => !dirty || confirm("要放棄尚未匯出的修改嗎？");
  function reset() {
    ++version; ++epoch; ++draw; clearTimeout(timer);
    if (dialog.open) dialog.close();
    for (const url of urls) URL.revokeObjectURL(url);
    urls.clear(); cache.clear(); revealed.clear(); allowed.clear();
    context = undefined; assets = {}; dirty = false;
    el("retry").hidden = true; el("feedback").textContent = "";
  }
  function fill(text, name, log, auth) {
    reset(); dismissLink();
    context = auth;
    if (log) assets = parser.collectImageAssets(log, auth ? "api" : "offline");
    editor.value = text; title.value = name || "";
    show = true; flags.online.checked = true; output.scrollTop = 0;
    status(text ? "已載入團錄。修改後可以直接匯出。" : "可匯入 .trpg.json 或 TXT，也可以直接貼上文字。");
    render();
  }
  function loadLog(log, auth) {
    fill(parser.serializeBotLog(log),log.name,log,auth);
  }
  function getResource(key) {
    if (cache.has(key)) return cache.get(key);
    const v = epoch;
    const work = (async () => {
      const asset = assets[key];
      let result;
      if (asset?.source === "offline") {
        result = {status:"ready",bytes:api.dataUrlToBytes(asset.dataUrl,asset.mime),mime:asset.mime};
      } else if (asset && context) {
        result = await api.fetchProtectedImage(context,asset);
      } else if (allowed.has(key)) {
        result = await api.fetchExternalImage(key);
      } else return {status:"unavailable"};
      if (v !== epoch) return {status:"unavailable"};
      if (result.status === "ready") {
        const blob = new Blob([result.bytes],{type:result.mime});
        const url = URL.createObjectURL(blob);
        urls.add(url);
        const test = new Image();
        test.src = url;
        try {
          await test.decode();
          if (test.naturalWidth*test.naturalHeight > 24000000) throw Error();
        } catch {
          URL.revokeObjectURL(url); urls.delete(url);
          return {status:"error",error:"圖片損壞或尺寸過大"};
        }
        return {...result,url};
      }
      return result;
    })().catch(() => ({status:"error",error:"無法讀取圖片"}));
    cache.set(key,work);
    return work;
  }
  function picture(part,opt) {
    const wrap = node("span");
    const external = part.source === "external";
    const key = external ? part.url : part.id;
    const asset = external ? null : assets[key];
    const action = (label,run) => {
      const btn = node("button", label); btn.onclick = run; wrap.replaceChildren(btn);
    };
    if (!opt.online || !show) {
      wrap.textContent = external ? part.raw : "〔圖片已隱藏〕";
    } else if (external && !allowed.has(key)) {
      action("允許載入圖片 · " + new URL(key).hostname, () => {allowed.add(key); render()});
    } else if (!external && !asset?.available) {
      wrap.append(node("span","〔圖片無法讀取〕","note"));
    } else if (asset?.spoiler && !revealed.has(key)) {
      action("劇透圖片 · 點擊揭露", () => {revealed.add(key); render()});
    } else {
      const pass = draw;
      const label = asset?.name || part.alt || "圖片";
      wrap.textContent = "正在讀取圖片…";
      getResource(key).then(result => {
        if (pass !== draw || !wrap.isConnected) return;
        if (!result.url) {
          action((result.error || "圖片讀取失敗") + " · 重試", () => {cache.delete(key);render()});
          return;
        }
        const img = node("img"); img.alt = label; img.loading = "lazy"; img.src = result.url;
        const button = node("button", undefined, "pic"); button.append(img);
        button.setAttribute("aria-label","放大圖片 " + label);
        button.onclick = () => {
          el("large").src = result.url; el("large").alt = label; el("caption").textContent = label;
          dialog.showModal(); el("close").focus();
        };
        wrap.replaceChildren(button);
        if (asset?.spoiler) {
          const hide = node("button","重新遮蔽");
          hide.onclick = () => { revealed.delete(key); render(); };
          wrap.append(hide);
        }
      });
    }
    return wrap;
  }
  const colors = ["#126899","#704498","#9f446e","#126d64","#915315","#375791","#91443a","#506833"];
  function render() {
    clearTimeout(timer);
    ++draw;
    const opt = options();
    el("show").textContent = show && opt.online ? "隱藏圖片" : "顯示圖片";
    const blocks = parser.parseLogContent(editor.value);
    const fragment = document.createDocumentFragment();
    let messages = 0, pictures = 0;
    for (const block of blocks) {
      if (block.kind === "chapter" || block.kind === "bookmark") {
        fragment.append(node(block.kind === "chapter" ? "h3" : "article",block.text,block.kind));
        continue;
      }
      const item = node("article",undefined,block.entryKind);
      if (block.author) {
        messages++;
        const line = node("div",undefined,"line");
        const color = colors[Number(parser.playerColorClass(block.author).split("-").pop())] || colors[0];
        const initial = node("span",parser.authorInitial(block.author),"initial");
        initial.style.backgroundColor = color;
        const name = node("strong",block.author); name.style.color = color;
        line.append(initial,name);
        const label = {dice:opt.dice && "擲骰",ooc:opt.ooc && "場外",narration:"旁白"}[block.entryKind];
        if (label) line.append(node("span",label,"tag"));
        if (opt.time && block.timestamp) line.append(node("time",block.timestamp));
        item.append(line);
      }
      const copy = node("div",undefined,"copy");
      for (const part of parser.parseInlineParts(block.text)) {
        if (part.type === "image") {
          pictures++; copy.append(picture(part,opt)); continue;
        }
        for (const text of part.value.split(/(`[^`\n]+`|\b\d+d\d+(?:[+-]\d+)?\b|[（(][^）)\n]+[）)])/gi)) {
          if (opt.framework && text.startsWith("`")) copy.append(node("code",text.slice(1,-1)));
          else if (opt.dice && /^\d+d\d+/i.test(text)) copy.append(node("b",text,"roll"));
          else if (opt.ooc && /^[（(]/.test(text)) copy.append(node("i",text));
          else copy.append(text);
        }
      }
      item.append(copy); fragment.append(item);
    }
    if (!blocks.length) {
      const blank = node("div",undefined,"empty");
      blank.append(node("div","✧"),node("h3","等待第一則發言"),node("p","匯入團錄或貼上文字，即可在這裡預覽。"));
      fragment.append(blank);
    }
    output.replaceChildren(fragment);
    el("size").textContent = messages+" 則發言　"+pictures+" 張圖片";
  }
  function changed(){
    version++; dirty = true;
    el("feedback").textContent = ""; clearTimeout(timer); timer = setTimeout(render,220);
  }
  editor.oninput = title.oninput = changed;
  el("clear").onclick = () => {if (askReplace()) { fill("",""); if (location.hash || location.search) { try { history.replaceState(null,"",location.pathname); } catch {} } }};
  el("format").onclick = () => {render();el("read").scrollIntoView({block:"nearest"})};
  el("show").onclick = () => {show = !show || !flags.online.checked; flags.online.checked = true; if (!show) revealed.clear(); render()};
  el("close").onclick = () => dialog.close();
  dialog.onclose = () => el("large").removeAttribute("src");
  dialog.onclick = event => {if (event.target === dialog) dialog.close()};
  el("import").onclick = () => el("file").click();
  el("file").onchange = async event => {
    const selected = event.target.files[0]; event.target.value = "";
    if (!selected || !askReplace()) return;
    const v = ++version;
    try {
      if (/\.txt$/i.test(selected.name)) {
        if (selected.size > 10*1024*1024) throw Error("TXT 檔案超過 10 MB，請分場匯入。");
        const text = await selected.text();
        if (v === version) fill(text,selected.name.slice(0,-4));
      } else {
        const log = await api.readOfflineLog(selected);
        if (v === version) loadLog(log);
      }
    } catch (error) { if (v === version) status(error.message,true); }
  };
  if (sample) {
    el("sample").hidden = false;
    el("sample").onclick = () => {if (askReplace()) loadLog(api.validateBotLog(sample,true))};
  }
  function dismissLink() {
    el("legacyUrl").value = "";
    el("legacyPanel").hidden = true;
  }
  el("legacy").onclick = () => {
    el("legacyPanel").hidden = false;
    el("legacyUrl").focus();
  };
  el("dismiss").onclick = dismissLink;
  el("decode").onclick = () => {
    try {
      const data = parser.importLegacyLink(el("legacyUrl").value);
      if (!askReplace()) return;
      fill(data.text, data.name);
    } catch (error) { status(error.message,true); }
  };
  el("legacyUrl").onkeydown = event => {
    if (event.key === "Enter") el("decode").click();
    if (event.key === "Escape") dismissLink();
  };
  async function openLink() {
    if (!askReplace()) return;
    const v = ++version;
    const hash = location.hash.slice(1);
    const q = hash.indexOf("?");
    const params = new URLSearchParams(q >= 0 ? hash.slice(q+1) : location.search);
    const route = hash.split("?")[0].match(/^\/log\/([^/]+)\/?$/);
    try {
      if (params.has("data")) {
        fill(parser.decodeLegacyContent(params.get("data")),params.get("name"));
      } else if (route) {
        // Use the current HTTPS origin only, including when opening old links with an api parameter.
        if (location.protocol !== "https:") throw Error("限時連結需在 Bot 網站開啟。離線請使用圖文檔。");
        if (params.has("api") && api.parseApiOrigin(params.get("api")) !== location.origin) {
          throw Error("連結指向其他網站，已停止載入。");
        }
        status("正在載入 Bot 團錄…");
        const { log, context:auth } = await api.fetchBotLog(location.origin,route[1]);
        if (v === version) loadLog(log,auth);
      }
    } catch (error) {
      if (v === version) { status(error.message,true); el("retry").hidden = false; }
    }
  }
  el("retry").onclick = openLink;
  async function save(kind) {
    if (!editor.value.trim()) {status("請先輸入或匯入日誌。",true,"feedback");return}
    const v = version;
    const name = parser.safeFileName(title.value);
    const ctx = {options:options(),showImages:show,revealedSpoilers:new Set(revealed),
      allowedExternal:new Set(allowed),assets,resolveInternal:getResource,resolveExternal:getResource};
    const btn = el(kind);
    try {
      btn.disabled = true;
      status("正在整理團錄…",false,"feedback");
      if (kind === "copy") {
        try {await navigator.clipboard.writeText(editor.value)}
        catch {editor.focus();editor.select();if (!document.execCommand("copy")) throw Error("請按 Ctrl+C 複製已選取的文字。")}
        status("已複製文字與圖片標記。",false,"feedback"); return;
      }
      if (kind === "txt") {
        exporter.downloadBlob(new Blob([editor.value],{type:"text/plain;charset=utf-8"}),name+".txt");
        status("TXT 僅含文字與圖片標記。",false,"feedback"); return;
      }
      const build = kind === "docx" ? exporter.buildDocx : exporter.buildOfflineHtml;
      const result = await build(name,parser.parseLogContent(editor.value),ctx);
      if (v !== version) {status("團錄已更新，請重新匯出。",true,"feedback"); return}
      exporter.downloadBlob(result.blob,name+"."+kind);
      status(result.warnings.length ? result.warnings.join("　") : "已產生檔案。未揭露的劇透圖不會匯出。",!!result.warnings.length,"feedback");
    } catch (error) {status(kind==="copy" ? error.message : "無法產生檔案，請檢查圖片或分段匯出。",true,"feedback")}
    finally {btn.disabled = false}
  }
  for (const kind of ["docx","html","txt","copy"]) el(kind).onclick = () => save(kind);
  render(); openLink();
  window.addEventListener("hashchange",openLink);
  return () => {window.removeEventListener("hashchange",openLink);reset();host.replaceChildren()};
}
