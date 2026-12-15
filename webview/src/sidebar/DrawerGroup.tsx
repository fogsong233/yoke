import { useTransient } from "../core/navigation";
import { Surface } from "../ui/Surface";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLongPress } from "../ui/useLongPress";
import { ThemeIcon } from "../ui/widgets";
import { SheetHandle, useSheetDismiss } from "../ui/Sheet";
import { NameInput } from "../project/NameInput";
import type { WorkspaceGroup } from "./groups";
import { ConfirmDialog, useDialogKeys, useOverlayDismiss } from "../workspace/dialogs";
import type { SidebarProps } from "./Sidebar";

type Actions = Pick<
  SidebarProps,
  "onRenameProject" | "onArchiveProject" | "onRestoreProject" | "onDeleteProject"
>;

export function DrawerGroup({
  group,
  root,
  device,
  add,
  expanded,
  current,
  toggle,
  actions,
  children,
  sessions,
}: {
  sessions: () => ReactNode;
  group: WorkspaceGroup;
  root: string;
  device?: string;
  add: { title: string; onClick: () => void };
  expanded: boolean;
  current: boolean;
  toggle: () => void;
  actions: Actions;
  children: ReactNode;
}) {
  const { project, label } = group;

  const trigger = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const canHold = !!(project || device);
  const hold = useLongPress(() => setMenu(true), canHold && !menu);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => setClosing(false), 420);
    return () => window.clearTimeout(timer);
  }, [closing]);

  return (
    <Surface className="ws-group drawer-group" data-expanded={expanded}>
      <Surface
        className={`ws-group-header drawer-group-header${project ? " ws-group-project" : ""}${current ? " current" : ""}`}
      >
        {project && renaming ? (
          <NameInput
            name={project.name}
            label="Project name"
            className="ws-group-rename"
            onDone={(name) => {
              setRenaming(false);
              if (name) actions.onRenameProject?.(project.id, name);
            }}
          />
        ) : (
          <Surface
            as="button"
            ref={trigger}
            className="ws-group-toggle"
            aria-label={`${expanded ? "Fold" : "Unfold"} ${label}${device ? " · " + device : ""}`}
            aria-expanded={expanded}
            aria-description={
              project
                ? "Hold or press Shift+F10 for project actions"
                : device
                  ? "Hold or press Shift+F10 for device details"
                  : undefined
            }
            title={root}
            {...(canHold && hold)}
            onKeyDown={(e) => {
              if (canHold && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) {
                e.preventDefault();
                setMenu(true);
              }
            }}
            onClick={() => {
              if (menu) return;
              setClosing(
                expanded &&
                  !!window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches,
              );
              toggle();
            }}
          >
            <span className="drawer-group-mark">
              <ThemeIcon name={project ? "view_kanban" : "folder_open"} />
            </span>
            {children}
          </Surface>
        )}
        <button className="ws-group-add" {...add}>
          <ThemeIcon name="add" />
        </button>
      </Surface>
      <div
        className="drawer-sessions"
        inert={!expanded}
        onTransitionEnd={(e) => {
          if (e.currentTarget === e.target && e.propertyName === "grid-template-rows" && !expanded)
            setClosing(false);
        }}
      >
        {(expanded || closing) && sessions()}
      </div>
      {menu && (
        <ActionSheet
          name={label}
          directory={root}
          scope={project ? "Project" : "Folder"}
          device={device}
          rename={project && actions.onRenameProject && (() => setRenaming(true))}
          archive={
            project && !project.archivedAt && actions.onArchiveProject
              ? () => actions.onArchiveProject?.(project.id)
              : undefined
          }
          restore={
            project?.archivedAt && actions.onRestoreProject
              ? () => actions.onRestoreProject?.(project.id)
              : undefined
          }
          onDelete={
            project && actions.onDeleteProject && (() => actions.onDeleteProject?.(project.id))
          }
          close={() => {
            setMenu(false);
            trigger.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </Surface>
  );
}

const glyphs = {
  Rename: "edit",
  Archive: "archive",
  Restore: "unarchive",
  Delete: "delete",
} as const;

export function WorkspaceRow({
  expressive,
  name,
  device,
  directory,
  title,
  className,
  onSelect,
  report,
  onArchive,
  onRestore,
  busy,
  onDelete,
  children,
}: {
  expressive: boolean;
  name: string;
  device?: string;
  directory?: string;
  title?: string;
  className: string;
  onSelect: () => void;
  report?: ReactNode;
  onArchive?: () => void;
  onRestore?: () => void;
  busy?: boolean;
  onDelete?: () => void;
  children: ReactNode;
}) {
  const trigger = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<"actions" | "confirm" | null>(null);
  const menu = mode === "actions";
  const managed = !!(directory || device || report || onDelete || onArchive || onRestore);
  const hold = useLongPress(() => setMode("actions"), expressive && managed && !mode);
  const close = () => {
    setMode(null);
    trigger.current?.focus({ preventScroll: true });
  };
  if (!expressive)
    return (
      <div className={className} title={title} onClick={onSelect}>
        {children}
      </div>
    );
  return (
    <>
      <Surface
        className={className}
        ref={trigger}
        title={title}
        role="button"
        tabIndex={0}
        aria-description={managed ? "Hold or press Shift+F10 for workspace actions" : undefined}
        {...hold}
        onClick={() => {
          if (!mode) onSelect();
        }}
        onKeyDown={(e) => {
          if (mode) return;
          if (managed && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) {
            e.preventDefault();
            setMode("actions");
          }
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect();
          }
        }}
      >
        {children}
      </Surface>
      {menu && (
        <ActionSheet
          name={name}
          scope="Workspace"
          directory={directory}
          device={device}
          report={report}
          archive={onArchive}
          restore={onRestore}
          busy={busy}
          onDelete={onDelete && (() => setMode("confirm"))}
          close={close}
        />
      )}
      {mode === "confirm" &&
        onDelete &&
        createPortal(
          <ConfirmDialog
            title="Delete workspace?"
            body={`Delete “${name}” and its history? This cannot be undone.`}
            confirmLabel="Delete workspace"
            danger
            onConfirm={onDelete}
            onClose={close}
          />,
          document.body,
        )}
    </>
  );
}

function ActionSheet({
  name,
  scope,
  directory,
  device,
  report,
  archive,
  restore,
  busy,
  rename,
  onDelete,
  close,
}: {
  name: string;
  scope: "Project" | "Workspace" | "Folder";
  directory?: string;
  device?: string;
  report?: ReactNode;
  archive?: () => void;
  restore?: () => void;
  busy?: boolean;
  rename?: () => void;
  onDelete?: () => void;
  close: () => void;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  const pressed = useRef<HTMLButtonElement | null>(null);
  const startedInside = useRef(false);
  const next = useRef<(() => void) | null>(null);
  const dismiss = useSheetDismiss(sheet, () => {
    close();
    next.current?.();
  });
  useTransient(dismiss);
  useDialogKeys(sheet, dismiss);
  const overlay = useOverlayDismiss(dismiss);
  const action = (label: keyof typeof glyphs, run?: () => void) =>
    run && (
      <button
        className={label === "Delete" ? "project-danger" : undefined}
        disabled={label === "Archive" && busy}
        title={label === "Archive" && busy ? "Workspace is still busy" : undefined}
        onClick={() => {
          next.current = run;
          dismiss();
        }}
      >
        <ThemeIcon name={glyphs[label]} />
        {label}
      </button>
    );
  return createPortal(
    <div
      className="dialog-overlay ui-overlay project-overlay"
      {...overlay}
      onPointerDownCapture={() => {
        startedInside.current = true;
      }}
      onPointerCancelCapture={() => {
        startedInside.current = false;
      }}
      onClickCapture={(e) => {
        if (e.detail && !startedInside.current) {
          e.preventDefault();
          e.stopPropagation();
        }
        startedInside.current = false;
      }}
    >
      <Surface
        ref={sheet}
        role="dialog"
        aria-modal="true"
        aria-label={`${scope} actions for ${name}`}
        className="dialog ui-sheet project-sheet"
        tabIndex={-1}
      >
        <SheetHandle title={name} close={dismiss} />
        <div
          className="ui-scroll"
          onPointerDownCapture={(e) => {
            pressed.current = (e.target as Element).closest("button");
          }}
          onPointerCancelCapture={() => {
            pressed.current = null;
          }}
          onClickCapture={(e) => {
            // A touch that opened the sheet can end above a newly mounted action.
            const button = (e.target as Element).closest("button");
            if (sheet.current?.inert || (e.detail && button !== pressed.current)) {
              e.preventDefault();
              e.stopPropagation();
            }
            pressed.current = null;
          }}
        >
          {device && <div className="sheet-device">{device}</div>}
          {directory && (
            <div className="sheet-directory" dir="auto">
              {directory}
            </div>
          )}
          {report}
          {action("Rename", rename)}
          {action("Archive", archive)}
          {action("Restore", restore)}
          {action("Delete", onDelete)}
        </div>
      </Surface>
    </div>,
    document.body,
  );
}
