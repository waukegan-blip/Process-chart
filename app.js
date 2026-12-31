import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged }
  from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import { getFirestore, collection, doc, addDoc, updateDoc, deleteDoc, getDocs, onSnapshot,
  query, orderBy, serverTimestamp, Timestamp, writeBatch }
  from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const app = document.getElementById("app");
let auth, db, user = null, isOwner = false, unsubs = [], render = 0;

// 小工具：建立元素（文字一律當純文字，不會被當成 HTML 執行）
function h(tag, props = {}, ...kids) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids.filter(k => k != null && k !== false));
  return el;
}
const pad = n => String(n).padStart(2, "0");
const fmt = d => `${d.getFullYear()}/${pad(d.getMonth()+1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const toInput = d => fmt(d).replaceAll("/", "-").replace(" ", "T");
const toDate = t => t ? t.toDate() : new Date();
const fail = e => alert("操作失敗：" + (e.code || e.message));
const pid = () => (location.hash.match(/^#\/p\/([A-Za-z0-9]+)$/) || [])[1];

function authButton() {
  if (user) return h("button", { textContent: "登出", onclick: () => signOut(auth).catch(fail) });
  return h("button", { textContent: "管理員登入", onclick: () =>
    signInWithPopup(auth, new GoogleAuthProvider()).catch(fail) });
}

// 能讀取專案清單的就是管理員（由資料庫規則決定）
async function checkOwner() {
  if (!user) return false;
  try { await getDocs(collection(db, "projects")); return true; }
  catch (e) { if (e.code === "permission-denied") return false; throw e; }
}

function route() {
  render++;
  unsubs.forEach(u => u()); unsubs = [];
  app.replaceChildren();
  document.title = "進度";
  if (pid()) projectPage(pid()); else homePage();
}

function homePage() {
  if (!isOwner) {
    app.append(
      h("p", { textContent: user ? "這個帳號沒有管理權限。" : "請使用分享連結查看專案。" }),
      authButton());
    return;
  }
  const list = h("div");
  const name = h("input", { placeholder: "新專案名稱", maxLength: 100, required: true });
  const form = h("form", { className: "card", onsubmit: async e => {
    e.preventDefault();
    if (!name.value.trim()) return;
    const value = name.value.trim(); name.value = "";
    await addDoc(collection(db, "projects"), { name: value, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }).catch(fail);
  } }, name, h("button", { className: "main", textContent: "新增專案", style: "margin-top:8px" }));
  app.append(h("div", { className: "row" }, h("h1", { textContent: "我的專案" }), authButton()), form, list);
  unsubs.push(onSnapshot(query(collection(db, "projects"), orderBy("updatedAt", "desc")), snap => {
    list.replaceChildren(...snap.docs.map(d => {
      const p = d.data({ serverTimestamps: "estimate" });
      return h("div", { className: "card row" },
        h("a", { className: "plain", href: "#/p/" + d.id },
          h("div", { textContent: p.name }),
          h("div", { className: "m", textContent: "更新於 " + fmt(toDate(p.updatedAt)) })),
        shareButton(d.id));
    }));
  }, fail));
}

function shareButton(id) {
  const btn = h("button", { textContent: "分享", onclick: async () => {
    const url = location.origin + location.pathname + "#/p/" + id;
    try {
      if (navigator.share) await navigator.share({ url });
      else { await navigator.clipboard.writeText(url); btn.textContent = "已複製連結"; }
    } catch (e) { if (e.name !== "AbortError") prompt("複製這個連結", url); }
  } });
  return btn;
}

const touch = id => updateDoc(doc(db, "projects", id), { updatedAt: serverTimestamp() });

function projectPage(id) {
  const title = h("h1"), updated = h("div", { className: "m" }), tools = h("div");
  const editor = h("div"), timeline = h("div", { style: "margin-top:20px" });
  if (isOwner) app.append(h("div", { className: "row" }, h("a", { href: "#/", textContent: "← 我的專案" }), authButton()));
  app.append(title, updated, tools, editor, timeline);
  if (!isOwner) app.append(h("div", { style: "margin-top:40px;text-align:right" }, authButton()));
  const ref = doc(db, "projects", id), events = collection(db, "projects", id, "events");
  let projectName = "";

  unsubs.push(onSnapshot(ref, snap => {
    if (!snap.exists()) {
      title.textContent = "找不到這個專案";
      updated.textContent = ""; tools.replaceChildren(); editor.replaceChildren(); timeline.replaceChildren();
      return;
    }
    const p = snap.data({ serverTimestamps: "estimate" });
    projectName = document.title = title.textContent = p.name;
    updated.textContent = "最後更新 " + fmt(toDate(p.updatedAt));
    if (isOwner && !tools.firstChild) {
      tools.append(h("div", { style: "display:flex;gap:8px;margin-top:8px" },
        shareButton(id),
        h("button", { textContent: "改名", onclick: () => {
          const n = prompt("專案名稱", projectName)?.trim();
          if (n) updateDoc(ref, { name: n, updatedAt: serverTimestamp() }).catch(fail);
        } }),
        h("button", { textContent: "刪除專案", onclick: () => removeProject(ref, events, projectName) })));
      editor.append(eventForm(id));
    }
  }, fail));

  unsubs.push(onSnapshot(query(events, orderBy("at", "desc")), snap => {
    // 編輯中的事件保留原本的表單，避免打到一半被重畫
    const editing = new Map([...timeline.children].filter(c => c.dataset.editing).map(c => [c.dataset.id, c]));
    timeline.replaceChildren(...snap.docs.map(d => editing.get(d.id) || eventItem(id, d.id, d.data())));
  }, fail));
}

async function removeProject(ref, events, name) {
  if (!confirm(`確定要刪除「${name}」和裡面所有事件嗎？無法復原。`)) return;
  try {
    const docs = (await getDocs(events)).docs;
    for (let i = 0; i < docs.length; i += 400) {
      const batch = writeBatch(db);
      docs.slice(i, i + 400).forEach(d => batch.delete(d.ref));
      await batch.commit();
    }
    await deleteDoc(ref);
    location.hash = "#/";
  } catch (e) { fail(e); }
}

function eventItem(projectId, eventId, ev) {
  const at = toDate(ev.at);
  const body = h("div", { className: "evbody" },
    h("div", { className: "m", textContent: fmt(at) }),
    h("b", { textContent: ev.title }),
    ev.body && h("p", { textContent: ev.body }),
    ev.image && h("img", { src: ev.image, alt: ev.title }));
  const item = h("div", { className: "ev" },
    h("div", { className: "axis" }, h("div", { className: "dot" }), h("div", { className: "line" })), body);
  item.dataset.id = eventId;
  if (isOwner) body.append(h("div", { style: "display:flex;gap:8px;margin-top:8px" },
    h("button", { textContent: "編輯", onclick: () => {
      item.dataset.editing = "1";
      body.replaceChildren(eventForm(projectId, eventId, ev, () => item.replaceWith(eventItem(projectId, eventId, ev))));
    } }),
    h("button", { textContent: "刪除", onclick: async () => {
      if (!confirm(`刪除「${ev.title}」？`)) return;
      try { await deleteDoc(doc(db, "projects", projectId, "events", eventId)); await touch(projectId); }
      catch (e) { fail(e); }
    } })));
  return item;
}

// 縮小並壓縮圖片，讓它能直接存進資料庫（單筆上限 1MB）
async function compress(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    let max = 1280, quality = 0.75, out;
    do {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = h("canvas", { width: Math.max(1, Math.round(img.width * k)), height: Math.max(1, Math.round(img.height * k)) });
      const g = c.getContext("2d");
      g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      out = c.toDataURL("image/jpeg", quality);
      max = Math.round(max * 0.8); quality = Math.max(0.5, quality - 0.05);
    } while (out.length > 300000);
    return out;
  } finally { URL.revokeObjectURL(url); }
}

function eventForm(projectId, eventId, ev, cancel) {
  const title = h("input", { placeholder: "標題", maxLength: 100, required: true, value: ev?.title || "" });
  const text = h("textarea", { placeholder: "內文（可不填）", rows: 3, maxLength: 5000, value: ev?.body || "" });

  // 時間：現在 / 自己選
  const group = "time-" + (eventId || "new");
  const nowR = h("input", { type: "radio", name: group, checked: !eventId });
  const pickR = h("input", { type: "radio", name: group, checked: !!eventId });
  const when = h("input", { type: "datetime-local", value: toInput(ev ? toDate(ev.at) : new Date()) });
  let timeTouched = false;
  when.oninput = () => timeTouched = true;
  const sync = () => { when.hidden = !pickR.checked; when.required = pickR.checked; };
  nowR.onchange = () => { timeTouched = true; sync(); };
  pickR.onchange = () => { if (!eventId) when.value = toInput(new Date()); sync(); };
  sync();

  let image = ev?.image || "", busy = false;
  const preview = h("div"), file = h("input", { type: "file", accept: "image/*" });
  const showImage = () => preview.replaceChildren(...(image ? [
    h("img", { src: image, alt: "預覽" }),
    h("button", { type: "button", textContent: "移除圖片", style: "margin-top:8px",
      onclick: () => { image = ""; file.value = ""; showImage(); } })] : []));
  showImage();
  const save = h("button", { className: "main", textContent: eventId ? "儲存" : "發布" });
  const error = h("div", { className: "err" });
  file.onchange = async () => {
    if (!file.files[0]) return;
    busy = true; save.disabled = true; error.textContent = "";
    try { image = await compress(file.files[0]); showImage(); }
    catch { error.textContent = "這張圖片讀不到，請換成 JPG 或 PNG。"; file.value = ""; }
    busy = false; save.disabled = false;
  };

  const form = h("form", { className: "card", onsubmit: async e => {
    e.preventDefault();
    if (busy) return;
    if (!title.value.trim()) { error.textContent = "請填標題。"; return; }
    let at;
    if (eventId && pickR.checked && !timeTouched) at = ev.at;
    else at = Timestamp.fromDate(nowR.checked ? new Date() : new Date(when.value));
    const data = { title: title.value.trim(), body: text.value.trim(), image, at };
    save.disabled = true; error.textContent = "";
    try {
      if (eventId) {
        await updateDoc(doc(db, "projects", projectId, "events", eventId), data);
        delete form.closest(".ev").dataset.editing;
        form.closest(".ev").replaceWith(eventItem(projectId, eventId, data));
      } else {
        await addDoc(collection(db, "projects", projectId, "events"), data);
        title.value = text.value = file.value = ""; image = ""; showImage();
        nowR.checked = true; sync();
      }
      await touch(projectId);
    } catch (err) { error.textContent = "儲存失敗：" + (err.code || err.message); }
    save.disabled = false;
  } },
    h("div", { className: "m", textContent: eventId ? "編輯事件" : "新增事件" }),
    title, text,
    h("div", { style: "display:flex;gap:16px;margin-top:8px" },
      h("label", {}, nowR, "現在時間"), h("label", {}, pickR, "自己選")),
    when,
    h("div", { className: "m", textContent: "圖片（可不填）", style: "margin-top:8px" }),
    file, preview, error,
    h("div", { style: "display:flex;gap:8px;margin-top:10px;justify-content:flex-end" },
      cancel && h("button", { type: "button", textContent: "取消", onclick: cancel }), save));
  return form;
}

if (Object.values(firebaseConfig).some(v => v.includes("請貼上"))) {
  app.textContent = "尚未填入 Firebase 設定（firebase-config.js）。";
} else {
  const fb = initializeApp(firebaseConfig);
  auth = getAuth(fb); db = getFirestore(fb);
  addEventListener("hashchange", route);
  onAuthStateChanged(auth, async u => {
    user = u;
    const mine = ++render;
    let owner = false;
    try { owner = await checkOwner(); } catch (e) { fail(e); }
    if (mine !== render) return;
    isOwner = owner; route();
  });
}
