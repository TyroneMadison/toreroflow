import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import { useToast } from "../components/Toasts";
import { useAppState } from "../state/AppState";
import { Empty, ErrorState, Loading } from "../components/states";
import { useIsPhone } from "../lib/phone";
import { Ic, Sheet } from "../components/analytics/phoneBits";
import { SwipeDel, useSoftDelete } from "../components/mobile/FlowBits";
import SwipeRow from "../components/mobile/SwipeRow";

/**
 * Create > Knowledge base: what a brand knows that nobody else does, as notes.
 *
 * Studio's Ideas, Brainstorm, Analyze's spin-offs, the insights game plan and
 * Super generate all read these notes (groundingFor in @toreroflow/db), and
 * the welcome form adds one. This page is where they are read, added and
 * deleted. It used to be a section of the Carousels page.
 */

interface KnowledgeNote {
  id: string;
  title: string;
  body: string;
  createdAt: string;
}

const SUB =
  "What this brand knows that nobody else does. Offers, objections, the questions customers actually ask. Ideas, Brainstorm, Analyze and game plans are written from this.";

export default function KnowledgeScreen() {
  const toast = useToast();
  const { selectedClient } = useAppState();
  const clientId = selectedClient?.id ?? null;
  const isPhone = useIsPhone();

  const [notes, setNotes] = useState<KnowledgeNote[] | null>(null);
  const [noteTitle, setNoteTitle] = useState("");
  const [noteBody, setNoteBody] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  // Phone: the note being read, and the add sheet.
  const [reading, setReading] = useState<KnowledgeNote | null>(null);
  const [adding, setAdding] = useState(false);

  // A failed refresh after an edit keeps what is on screen and toasts; only a
  // first load with nothing to show turns into the error state.
  const load = useCallback(async () => {
    if (!clientId) return;
    try {
      setNotes(await api.get<KnowledgeNote[]>(`/clients/${clientId}/knowledge`));
      setLoadError(null);
    } catch (err) {
      toast.fail("Could not load the knowledge base", err);
      setLoadError(err instanceof Error ? err.message : "could not load the knowledge base");
    }
  }, [clientId, toast]);

  useEffect(() => {
    setNotes(null);
    setLoadError(null);
    void load();
  }, [load]);

  const state = !clientId ? "empty" : notes === null ? (loadError ? "error" : "loading") : "ready";

  const addNote = async () => {
    if (!clientId || !noteTitle.trim() || !noteBody.trim()) return false;
    try {
      await api.post(`/clients/${clientId}/knowledge`, { title: noteTitle.trim(), body: noteBody.trim() });
      setNoteTitle("");
      setNoteBody("");
      await load();
      return true;
    } catch (err) {
      toast.fail("Could not save that note", err);
      return false;
    }
  };

  const removeNote = async (id: string) => {
    try {
      await api.del(`/clients/${clientId}/knowledge/${id}`);
      await load();
    } catch (err) {
      toast.fail("Could not delete that note", err);
      throw err;
    }
  };

  // Phone: a swiped note goes at once and is deleted after the Undo toast.
  const { hidden, del: delNote } = useSoftDelete(removeNote);

  const placeholder =
    state === "empty" ? (
      <Empty screen="knowledge" title="No brand selected" hint="Pick a brand in the dock to see its knowledge base." />
    ) : state === "error" ? (
      <ErrorState
        screen="knowledge"
        message={loadError}
        onRetry={() => {
          setLoadError(null);
          void load();
        }}
      />
    ) : state === "loading" ? (
      <Loading screen="knowledge" />
    ) : null;

  if (isPhone) {
    // Tap a note to read it, swipe it left to delete with Undo, and add one in a small sheet.
    const shown = (notes ?? []).filter((n) => !hidden.has(n.id));
    const count = shown.length;
    return (
      <section className="screen active mb-page fl-page" data-screen="knowledge" data-state={state}>
        <p className="mb-sub mb-subonly">{SUB}</p>
        {placeholder ?? (
          <section className="mb-card fl-card" aria-label="Knowledge base">
            <div className="fl-cardh">
              <h3 className="fl-h3">Notes</h3>
              <small>
                {count} {count === 1 ? "note" : "notes"}
              </small>
            </div>
            {count ? (
              <div className="fl-rows">
                {shown.map((n) => (
                  <div key={n.id} className="fl-swwrap">
                    <SwipeDel />
                    <SwipeRow className="fl-swrow" onLeft={() => delNote(n.id, n.title)}>
                      <button type="button" className="fl-krow" onClick={() => setReading(n)}>
                        <span className="mb-grow">
                          <b>{n.title}</b>
                          <small>{n.body}</small>
                        </span>
                        <Ic name="i-chev-r" />
                      </button>
                    </SwipeRow>
                  </div>
                ))}
              </div>
            ) : (
              <p className="fl-help">Nothing here yet. Ideas written from an empty knowledge base are generic, so add what you know first.</p>
            )}
            <button type="button" className="fl-addrow" onClick={() => setAdding(true)}>
              <Ic name="i-plus" />
              Add to the knowledge base
            </button>
            {count > 0 && <p className="fl-help">Tap a note to read it. Swipe one left to delete it.</p>}
          </section>
        )}

        {reading && (
          <Sheet
            label={reading.title}
            title={reading.title}
            onClose={() => setReading(null)}
            foot={
              <>
                <button
                  type="button"
                  className="mb-btn danger"
                  onClick={() => {
                    delNote(reading.id, reading.title);
                    setReading(null);
                  }}
                >
                  <Ic name="i-trash" />
                  Delete
                </button>
                <button type="button" className="mb-btn" onClick={() => setReading(null)}>
                  Done
                </button>
              </>
            }
          >
            <p className="mb-p fl-note">{reading.body}</p>
          </Sheet>
        )}
        {adding && (
          <Sheet
            label="Add to the knowledge base"
            title="Add to the knowledge base"
            sub="Ideas, Brainstorm, Analyze and game plans are written from what is here."
            onClose={() => setAdding(false)}
            foot={
              <>
                <button type="button" className="mb-btn" onClick={() => setAdding(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="mb-btn pri"
                  disabled={!noteTitle.trim() || !noteBody.trim()}
                  data-testid="knowledge.add-note"
                  onClick={() => void addNote().then((ok) => ok && setAdding(false))}
                >
                  Add
                </button>
              </>
            }
          >
            <div className="mb-field">
              <label htmlFor="kb-ntitle">Title</label>
              <input id="kb-ntitle" className="mb-input" value={noteTitle} placeholder="Common objections" onChange={(e) => setNoteTitle(e.target.value)} />
            </div>
            <div className="mb-field">
              <label htmlFor="kb-nbody">What to remember</label>
              <textarea
                id="kb-nbody"
                className="mb-input fl-ta"
                rows={5}
                value={noteBody}
                placeholder="They think financing at the dealer is always worse. It is not, and here is why."
                onChange={(e) => setNoteBody(e.target.value)}
              />
            </div>
          </Sheet>
        )}
      </section>
    );
  }

  return (
    <section className="screen active" data-screen="knowledge" data-state={state}>
      <div className="topbar">
        <div className="h">
          <h2>Knowledge base</h2>
          <p>{SUB}</p>
        </div>
      </div>

      <div className="stage">
        {placeholder ?? (
          <div className="card glass">
            <h3>Add a note</h3>
            <div className="pcontact" style={{ maxWidth: 640 }}>
              <label className="cfield">
                <span className="lab">Title</span>
                <input className="field-in" value={noteTitle} placeholder="Common objections" onChange={(e) => setNoteTitle(e.target.value)} />
              </label>
              <label className="cfield">
                <span className="lab">What to remember</span>
                <textarea
                  className="field-in"
                  rows={4}
                  value={noteBody}
                  placeholder="They think financing at the dealer is always worse. It is not, and here is why."
                  onChange={(e) => setNoteBody(e.target.value)}
                />
              </label>
              <button className="cbtn" disabled={!noteTitle.trim() || !noteBody.trim()} data-testid="knowledge.add-note" onClick={() => void addNote()}>
                Add to the knowledge base
              </button>
            </div>

            {notes?.length ? (
              notes.map((n) => (
                <div className="best" key={n.id}>
                  <div className="l">
                    <b>{n.title}</b>
                    <div className="sub" style={{ whiteSpace: "pre-wrap" }}>
                      {n.body}
                    </div>
                  </div>
                  <button className="dangerbtn" onClick={() => void removeNote(n.id).catch(() => undefined)}>
                    Delete
                  </button>
                </div>
              ))
            ) : (
              <p className="insworking" style={{ marginTop: 10 }}>
                Nothing here yet. Ideas written from an empty knowledge base are generic, so add what you know first.
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
