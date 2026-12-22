import { Action, ActionPanel, Icon, List, PopToRootType, closeMainWindow } from "@raycast/api";
import { useEffect, useState } from "react";
import { applySuggestions, type Suggestion } from "./core/review";
import { plainMarkdown } from "./raycast/markdown";
import { getModel } from "./raycast/preferences";
import { pasteResult, readSelection, reportError, reviewSelection, sourceApp } from "./raycast/selection";

export default function Command() {
  const [selected, setSelected] = useState("");
  const [source, setSource] = useState<string>();
  const [suggestions, setSuggestions] = useState<Suggestion[]>();
  const [accepted, setAccepted] = useState<ReadonlySet<number>>(new Set());

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const text = await readSelection();
        const app = await sourceApp();
        const found = await reviewSelection(text, getModel());
        if (!mounted) return;
        setSelected(text);
        setSource(app);
        setSuggestions(found);
      } catch (err) {
        try {
          await closeMainWindow({ popToRootType: PopToRootType.Immediate });
        } catch (closeErr) {
          console.error("Could not close the window:", closeErr);
        }
        await reportError(err);
      }
    })().catch((err) => console.error(err));
    return () => {
      mounted = false;
    };
  }, []);

  function toggle(start: number) {
    const next = new Set(accepted);
    if (!next.delete(start)) next.add(start);
    setAccepted(next);
  }

  const apply = (chosen: Suggestion[]) => pasteResult(selected, applySuggestions(selected, chosen), source);
  const chosen = suggestions?.filter((s) => accepted.has(s.start)) ?? [];
  /** The whole text as it would be pasted if this suggestion were accepted too. */
  const preview = (current: Suggestion) =>
    applySuggestions(selected, suggestions?.filter((s) => s === current || accepted.has(s.start)) ?? []);

  return (
    <List isLoading={suggestions === undefined} isShowingDetail={Boolean(suggestions?.length)}>
      {suggestions?.length === 0 && <List.EmptyView icon={Icon.CheckCircle} title="No Suggestions" />}
      {suggestions?.map((s) => (
        <List.Item
          key={s.start}
          title={s.replacement || `Remove “${s.original}”`}
          icon={accepted.has(s.start) ? Icon.CheckCircle : Icon.Circle}
          keywords={[s.category]}
          detail={
            <List.Item.Detail
              markdown={[
                "**Before**",
                plainMarkdown(s.original),
                "**After**",
                plainMarkdown(s.replacement),
                `_${s.category}_`,
                "---",
                "**Full text with this change**",
                plainMarkdown(preview(s)),
              ].join("\n\n")}
            />
          }
          actions={
            <ActionPanel>
              <Action
                title={accepted.has(s.start) ? "Skip Suggestion" : "Accept Suggestion"}
                onAction={() => toggle(s.start)}
              />
              <Action title={`Apply Accepted (${chosen.length})`} icon={Icon.Check} onAction={() => apply(chosen)} />
              <Action
                title="Accept All and Apply"
                icon={Icon.CheckCircle}
                shortcut={{ modifiers: ["cmd", "shift"], key: "a" }}
                onAction={() => apply(suggestions)}
              />
              <Action.CopyToClipboard title="Copy Result" content={applySuggestions(selected, chosen)} />
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
