import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import "@fontsource-variable/figtree/wght.css";
import "@fontsource-variable/gabarito/wght.css";
import "./style.css";
import { isDay } from "../../shared/model";
import { app, linkToken, start, useStore, waiting } from "./store";
import { Icon, openSheet, SheetHost, ToastHost, type IconName } from "./ui";
import { AddMenu } from "./forms";
import { Baby, Calendar, Files, Lists, Today } from "./screens";
import { refreshPush, Settings, Unlock } from "./settings";

const TABS: [IconName, string][] = [["today", "Today"], ["lists", "Lists"], ["calendar", "Calendar"], ["baby", "Baby"], ["files", "Files"]];

function useHash() {
  const [hash, set] = useState(location.hash.slice(1));
  useEffect(() => {
    const f = () => set(location.hash.slice(1));
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
  }, []);
  return hash.split("/");
}

function App() {
  useStore();
  const [screen = "today", part = ""] = useHash();
  useEffect(() => scrollTo(0, 0), [screen]);
  if (!app.loaded) return null;
  if (app.link === "locked") return <Unlock />;
  const day = screen === "calendar" && isDay(part) ? part : app.today;
  const current = screen === "settings" ? screen : TABS.find(([k]) => k === screen)?.[0] ?? "today";
  return (
    <>
      <nav aria-label="Main">
        <b class="brand">Home and baby</b>
        {TABS.map(([k, label]) => <a key={k} href={`#${k}`} aria-current={current === k ? "page" : undefined}><i><Icon name={k} /></i>{label}</a>)}
        <button class="add" aria-label="Add something" onClick={() => openSheet(<AddMenu day={day} />)}><Icon name="plus" size={26} width={2.2} /><span>Add</span></button>
        <a class="wide" href="#settings" aria-current={current === "settings" ? "page" : undefined}><i><Icon name="settings" /></i>Settings</a>
      </nav>
      {app.link === "offline" && <p class="offline" role="status">No connection. {waiting() ? "Your changes are saved here and will sync later." : "Showing what's saved on this device."}</p>}
      {current === "lists" ? <Lists tab={part} /> : current === "calendar" ? <Calendar day={day} /> : current === "baby" ? <Baby /> : current === "files" ? <Files />
        : current === "settings" ? <Settings /> : <Today />}
      <SheetHost />
      <ToastHost />
    </>
  );
}

const link = linkToken();
if (location.pathname === "/" && link) location.replace(`/h/${link}${location.hash}`);
else {
  render(<App />, document.getElementById("app")!);
  void start().then(() => { if (app.link === "ok") refreshPush().catch(() => {}); });
  if ("serviceWorker" in navigator) {
    void navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready).then((r) => {
      if (location.pathname.startsWith("/h/") && app.link !== "locked") r.active?.postMessage({ keep: location.origin + location.pathname });
    }).catch(() => {});
    navigator.serviceWorker.addEventListener("message", (e) => { if (e.data?.go) location.hash = e.data.go; });
  }
}
