"use client";
import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";

type Detail = { title: string; usage: unknown };
export function UsageDetail({
  tenant,
  application,
  record,
}: {
  tenant: string;
  application: string;
  record: string;
}) {
  const base =
    "/api/web/v1/tenants/" +
    encodeURIComponent(tenant) +
    "/applications/" +
    encodeURIComponent(application) +
    "/usage/";
  const [data, setData] = useState<Detail | null>(null),
    [message, setMessage] = useState("");
  const generation = useRef(0),
    root = useRef<HTMLElement>(null);
  useEffect(() => {
    let controller = new AbortController();
    function clear() {
      generation.current++;
      controller.abort();
      if (root.current) root.current.hidden = true;
      setData(null);
      setMessage("");
    }
    async function load() {
      clear();
      controller = new AbortController();
      const g = generation.current;
      try {
        const r = await fetch(base + encodeURIComponent(record), {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!r.ok) throw Error();
        const row = await r.json();
        if (g === generation.current) setData(row);
      } catch {
        if (g === generation.current) setMessage("当前无法查看该明细，请核对账号和应用权限。");
      }
      if (g === generation.current && root.current) root.current.hidden = false;
    }
    function visibility() {
      if (document.hidden) clear();
      else void load();
    }
    void load();
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", load);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      clear();
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", load);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [base, record]);
  async function download() {
    const g = generation.current;
    try {
      const s = await fetch("/api/web/v1/session", { cache: "no-store" });
      if (!s.ok) throw Error();
      const { csrfToken } = await s.json();
      const r = await fetch(base + "export", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
        body: "{}",
      });
      if (!r.ok) throw Error();
      const blob = await r.blob();
      if (g !== generation.current) return;
      const link = document.createElement("a");
      const url = URL.createObjectURL(blob);
      link.href = url;
      link.download = "usage.csv";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      if (g === generation.current) setMessage("当前无权导出该应用的用量明细。");
    }
  }
  return (
    <main className="mx-auto max-w-3xl p-6" ref={root}>
      <h1 className="text-xl font-semibold">调用用量明细</h1>
      {data && (
        <>
          <h2 className="mt-6 font-medium">{data.title}</h2>
          <pre className="my-4 overflow-auto">
            {typeof data.usage === "string" ? data.usage : JSON.stringify(data.usage, null, 2)}
          </pre>
          <button type="button" onClick={download} className="inline-flex items-center gap-2">
            <Download size={16} />
            导出用量
          </button>
        </>
      )}
      <p role="status">{message}</p>
    </main>
  );
}
