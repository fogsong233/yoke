import type { HostInfo } from "../src/state/useServer";
import { act, fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CreateWorkspaceDialog } from "../src/workspace/dialogs";
describe("CreateWorkspaceDialog", () => {
  const hosts: HostInfo[] = [{ id: "local", label: "Local", type: "local", connected: true }];

  function setup(dirSuggestions = { prefix: "", dirs: [] as string[] }) {
    const onCreate = vi.fn();
    const onListDirs = vi.fn();
    const utils = render(
      <CreateWorkspaceDialog
        hosts={hosts}
        onClose={() => {}}
        onCreate={onCreate}
        onListDirs={onListDirs}
        dirSuggestions={dirSuggestions}
      />,
    );
    const pathInput = utils.getByPlaceholderText("~/workspace/...") as HTMLInputElement;
    return { ...utils, onCreate, onListDirs, pathInput };
  }

  it("requests directory completion while typing (debounced)", () => {
    vi.useFakeTimers();
    try {
      const { onListDirs, pathInput } = setup();
      fireEvent.change(pathInput, { target: { value: "/home/y" } });
      fireEvent.change(pathInput, { target: { value: "/home/yk" } });
      expect(onListDirs).not.toHaveBeenCalled();
      vi.advanceTimersByTime(150);
      // Only the final value survives the debounce.
      expect(onListDirs).toHaveBeenCalledTimes(1);
      expect(onListDirs).toHaveBeenCalledWith("/home/yk");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows suggestions matching the current input and completes on click", () => {
    const { pathInput, getByText, rerender, onCreate, onListDirs } = setup();
    fireEvent.change(pathInput, { target: { value: "/home/yk" } });
    rerender(
      <CreateWorkspaceDialog
        hosts={hosts}
        onClose={() => {}}
        onCreate={onCreate}
        onListDirs={onListDirs}
        dirSuggestions={{ prefix: "/home/yk", dirs: ["/home/ykiko/"] }}
      />,
    );
    fireEvent.mouseDown(getByText("/home/ykiko/"));
    expect(pathInput.value).toBe("/home/ykiko/");
  });

  it("ignores stale suggestions for older input", () => {
    const { pathInput, container, onCreate, onListDirs, rerender } = setup();
    fireEvent.change(pathInput, { target: { value: "/tmp/x" } });
    rerender(
      <CreateWorkspaceDialog
        hosts={hosts}
        onClose={() => {}}
        onCreate={onCreate}
        onListDirs={onListDirs}
        dirSuggestions={{ prefix: "/home/yk", dirs: ["/home/ykiko/"] }}
      />,
    );
    expect(container.querySelector(".dir-suggest")).toBeNull();
  });

  it("submits name + path, defaulting the name to the folder basename", () => {
    const { pathInput, onCreate, getByText } = setup();
    fireEvent.change(pathInput, { target: { value: "/home/ykiko/clice" } });
    fireEvent.click(getByText("Create"));
    expect(onCreate).toHaveBeenCalledWith("clice", "/home/ykiko/clice", "local", undefined);
  });

  it("chooses the device with the saved folder, including matching paths on different devices", () => {
    const onCreate = vi.fn();
    const { getByLabelText, getByText } = render(
      <CreateWorkspaceDialog
        hosts={[...hosts, { id: "linux", type: "remote", connected: true, label: "Linux" }]}
        targetProjectId="p"
        folders={[
          { hostId: "local", path: "/src" },
          { hostId: "linux", path: "/src" },
        ]}
        onClose={() => {}}
        onCreate={onCreate}
        onListDirs={() => {}}
        dirSuggestions={{ prefix: "", dirs: [] }}
      />,
    );
    fireEvent.change(getByLabelText("Project folder"), { target: { value: "1" } });
    fireEvent.click(getByText("Create"));
    expect(onCreate).toHaveBeenCalledWith("src", "/src", "linux", undefined);
  });

  it("names the project a folder outside every project starts, and only that", () => {
    const onCreate = vi.fn();
    const { getByPlaceholderText, queryByLabelText, getByLabelText, getByText } = render(
      <CreateWorkspaceDialog
        hosts={hosts}
        onClose={() => {}}
        onCreate={onCreate}
        onListDirs={() => {}}
        dirSuggestions={{ prefix: "", dirs: [] }}
        projectFolders={["/repo/clice", "/wt/clice-x"]}
      />,
    );
    const pathInput = getByPlaceholderText("~/workspace/...");
    for (const known of ["/repo/clice", "/repo/clice/src/", "/wt/clice-x"]) {
      fireEvent.change(pathInput, { target: { value: known } });
      expect(queryByLabelText("Project")).toBeNull();
    }
    fireEvent.change(pathInput, { target: { value: "/repo/clice2" } });
    expect((getByLabelText("Project") as HTMLInputElement).placeholder).toBe("clice2");
    fireEvent.change(getByLabelText("Project"), { target: { value: " Clice Two " } });
    fireEvent.click(getByText("Create"));
    expect(onCreate).toHaveBeenCalledWith("clice2", "/repo/clice2", "local", "Clice Two");
  });

  it("closes the suggestion list when the path input loses focus (mobile has no Esc)", () => {
    vi.useFakeTimers();
    try {
      const { pathInput, container, onCreate, onListDirs, rerender } = setup();
      fireEvent.change(pathInput, { target: { value: "/home/yk" } });
      rerender(
        <CreateWorkspaceDialog
          hosts={hosts}
          onClose={() => {}}
          onCreate={onCreate}
          onListDirs={onListDirs}
          dirSuggestions={{ prefix: "/home/yk", dirs: ["/home/ykiko/"] }}
        />,
      );
      expect(container.querySelector(".dir-suggest")).not.toBeNull();

      fireEvent.blur(pathInput);
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(container.querySelector(".dir-suggest")).toBeNull();

      // Refocusing brings it back before the user types anything.
      fireEvent.focus(pathInput);
      expect(container.querySelector(".dir-suggest")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the list open across a quick blur/focus (tapping a suggestion)", () => {
    vi.useFakeTimers();
    try {
      const { pathInput, container, onCreate, onListDirs, rerender } = setup();
      fireEvent.change(pathInput, { target: { value: "/home/yk" } });
      rerender(
        <CreateWorkspaceDialog
          hosts={hosts}
          onClose={() => {}}
          onCreate={onCreate}
          onListDirs={onListDirs}
          dirSuggestions={{ prefix: "/home/yk", dirs: ["/home/ykiko/"] }}
        />,
      );
      fireEvent.blur(pathInput);
      fireEvent.focus(pathInput); // cancels the pending close
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(container.querySelector(".dir-suggest")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
