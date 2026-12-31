"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { bindingConflict, BindingSlot, Command, commands, defaultShortcuts, keyBinding, mouseBinding, restoreShortcuts, shortcutLabel, ShortcutPreferences } from "@/lib/workstation/shortcuts";
import "./shortcut-settings.css";

const eventName = "workstation-shortcuts-changed";
export function useShortcutPreferences(mode: "demo" | "application") {
  const key = `execution-lab:workstation:shortcuts:${mode}:v1`;
  const [value, setValue] = useState(defaultShortcuts);
  const [error, setError] = useState("");
  useEffect(() => {
    const load = () => {
      try { setValue(restoreShortcuts(JSON.parse(localStorage.getItem(key) ?? "null"))); setError(""); }
      catch { setValue(defaultShortcuts()); setError("Shortcuts could not be read from device storage. Defaults are in use."); }
    };
    load();
    const changed = (event: StorageEvent) => { if (event.key === key || event.key === null) load(); };
    window.addEventListener("storage", changed);
    window.addEventListener(eventName, load);
    return () => { window.removeEventListener("storage", changed); window.removeEventListener(eventName, load); };
  }, [key]);
  const save = useCallback((next: ShortcutPreferences) => {
    setValue(next);
    try { localStorage.setItem(key, JSON.stringify(next)); setError(""); window.dispatchEvent(new Event(eventName)); }
    catch { setError("Shortcuts work for this session but could not be saved on this device."); }
  }, [key]);
  return { value, save, error };
}

export function ShortcutSettings({ value, onChange, error = "" }: { value: ShortcutPreferences; onChange: (value: ShortcutPreferences) => void; error?: string }) {
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<{ id: string; slot: BindingSlot } | null>(null);
  const recordingRightClick = useRef<HTMLButtonElement | null>(null);
  const [message, setMessage] = useState("");
  const assign = (id: string, slot: BindingSlot, binding: string | null) => {
    const problem = binding && bindingConflict(id, binding, value, slot);
    if (problem) { setMessage(problem); return; }
    onChange({ ...value, [slot]: { ...value[slot], [id]: binding } });
    setRecording(null); setMessage("Shortcut saved on this device.");
  };
  const bindingControl = (command: Command, slot: BindingSlot) => {
    const { id, label } = command;
    const mouse = slot === "mouseBindings";
    const active = recording?.id === id && recording.slot === slot;
    const description = `${mouse ? "mouse " : ""}shortcut for ${label}`;
    const recordClick = (event: React.MouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      const binding = mouseBinding(event);
      if (binding) assign(id, slot, binding);
      else setMessage("Choose a left, middle or right click.");
    };
    return <div className="ws-key-control">
      <span>{mouse ? "Mouse" : "Keyboard"}</span>
      <button type="button" className={`ws-key-binding ${active ? "recording" : ""}`} aria-label={`Set ${description}`} aria-pressed={active}
        onClick={event => {
          if (mouse && active && event.detail > 0) { recordClick(event); return; }
          event.currentTarget.focus({ preventScroll: true });
          setRecording({ id, slot });
          setMessage(mouse ? "Click the same button with your preferred mouse button and modifiers. Esc cancels." : "Press the new shortcut. Esc cancels.");
        }}
        onMouseDown={event => {
          recordingRightClick.current = mouse && active && event.button === 2 ? event.currentTarget : null;
          if (mouse && active) event.preventDefault();
        }}
        onAuxClick={event => { if (mouse && active) recordClick(event); }}
        onContextMenuCapture={event => {
          // On Windows, auxclick may already have saved the binding and ended recording.
          if (recordingRightClick.current === event.currentTarget) event.preventDefault();
          recordingRightClick.current = null;
        }}
        onBlur={() => { if (active) { setRecording(null); setMessage(""); } }}
        onKeyDown={event => {
          if (!active || event.key === "Tab") return;
          event.preventDefault(); event.stopPropagation();
          if (event.key === "Escape") { setRecording(null); setMessage("Recording cancelled."); return; }
          if (mouse || event.nativeEvent.isComposing || event.repeat || event.getModifierState("AltGraph")) return;
          const binding = keyBinding(event.nativeEvent); if (binding) assign(id, slot, binding);
        }}><kbd>{active ? (mouse ? "Click here…" : "Press keys…") : shortcutLabel(value[slot][id])}</kbd></button>
      <button type="button" aria-label={`Clear ${description}`} disabled={!value[slot][id]} onClick={() => assign(id, slot, null)}>Clear</button>
      <button type="button" aria-label={`Reset ${description}`} onClick={() => assign(id, slot, mouse ? command.mouseBinding ?? null : command.binding)}>Reset</button>
    </div>;
  };
  return <div className="ws-key-settings">
    <p>Workstation → Keyboard shortcuts</p>
    <p>Click a chart or focus it with Tab to use chart keys. Mouse shortcuts work on chart plots only. Use Shift, Ctrl / Cmd or Alt with left click. Middle and right clicks also work on their own.</p>
    <p>Disabling keyboard shortcuts also disables mouse shortcuts. Changes are saved on this device and shared by the trades and journal views.</p>
    <div className="ws-key-options">
      <label><input type="checkbox" checked={value.enabled} onChange={e => onChange({ ...value, enabled: e.target.checked })} /> Enable keyboard shortcuts</label>
      <label><input type="checkbox" checked={value.singleKeys} onChange={e => onChange({ ...value, singleKeys: e.target.checked })} /> Enable single-letter shortcuts</label>
      <button type="button" onClick={() => { onChange(defaultShortcuts()); setRecording(null); setMessage("Default shortcuts restored."); }}>Reset all shortcuts</button>
    </div>
    <input className="ws-key-search" type="search" aria-label="Search keyboard shortcuts" placeholder="Search actions or keys…" value={query} onChange={e => setQuery(e.target.value)} />
    <p className="ws-key-message" role="status">{error || message || "Select a binding, then press your keys or click the same button again to record a mouse shortcut. Esc cancels."}</p>
    <div className="ws-key-list">
      {commands.filter(c => `${c.label} ${shortcutLabel(value.bindings[c.id])} ${shortcutLabel(value.mouseBindings[c.id])}`.toLowerCase().includes(query.toLowerCase())).map(command => <div className="ws-key-row" key={command.id}>
        <div><strong>{command.label}</strong><small>{command.scope === "chart" ? "Focused chart" : "Workstation · outside text fields"}</small></div>
        <div className="ws-key-controls">
          {bindingControl(command, "bindings")}
          {bindingControl(command, "mouseBindings")}
        </div>
      </div>)}
    </div>
    <p>Esc cancels the current drawing or closes a dialog. Press it again to restore a fullscreen chart.</p>
  </div>;
}

export function WorkstationShortcutSettings() {
  const shortcuts = useShortcutPreferences("application");
  return <ShortcutSettings value={shortcuts.value} onChange={shortcuts.save} error={shortcuts.error} />;
}
