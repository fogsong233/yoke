// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MdBlock } from "../src/chat/markdown";
import {
  detectMermaidDiagram,
  estimateTextWidth,
  layoutMermaidDiagram,
  parseMermaidDiagram,
} from "../src/chat/mermaidFlow";

const CHORD_FLOWCHART = `flowchart TD
    A["1. 读取语境<br/>光标左512字 KV / 右128字 FIM / 本文L2热词 / 括号栈"] --> B["2. 每按一键 (&lt;1ms 音节图)<br/>全拼 + 前缀简拼 + 模糊/错拼 + 英文 + 符号边"]
    B --> C["3. 24.8M ChordLM 增量打分<br/>融合：按键代价 + 模型语义 + L2文档记忆 + 有门控个人记忆"]
    C --> D["4. 滞回防闪烁 & 分段展示<br/>高置信段正常显示，低置信段轻微弱提示"]
    D --> E{"结果对了？"}
    E -- "对了：空格上屏" --> F["5a. 高置信下词预测 + 键盘符号键位高亮<br/>(候选栏绝不塞符号)"]
    E -- "某段错了：一动纠正" --> G["5b. 点错段换词(余段自动重算) / 以词定字 / 长按别再出"]
    G --> F
    F --> H["6. 延迟结算 (~8秒定稿后对比)<br/>只学定稿与回改信号；全删丢弃；粘贴只进本文L2"]`;

afterEach(() => {
  cleanup();
});

describe("Mermaid parser & Sugiyama layout", () => {
  it("parses and lays out the Chord CJK flowchart with entities, diamond fork, and zero overlap", () => {
    const parsed = parseMermaidDiagram(CHORD_FLOWCHART);
    expect(parsed).not.toBeNull();
    expect(parsed!.kind).toBe("flowchart");
    expect(parsed!.direction).toBe("TD");
    expect(parsed!.nodes.map((n) => n.id)).toEqual(["A", "B", "C", "D", "E", "F", "G", "H"]);
    expect(parsed!.edges).toHaveLength(8);

    const nodeB = parsed!.nodes.find((n) => n.id === "B")!;
    expect(nodeB.lines).toEqual([
      "2. 每按一键 (<1ms 音节图)",
      "全拼 + 前缀简拼 + 模糊/错拼 + 英文 + 符号边",
    ]);
    const nodeE = parsed!.nodes.find((n) => n.id === "E")!;
    expect(nodeE.shape).toBe("diamond");
    expect(nodeE.label).toBe("结果对了？");

    const edgeEF = parsed!.edges.find((e) => e.from === "E" && e.to === "F")!;
    const edgeEG = parsed!.edges.find((e) => e.from === "E" && e.to === "G")!;
    expect(edgeEF.label).toBe("对了：空格上屏");
    expect(edgeEG.label).toBe("某段错了：一动纠正");

    const layout = layoutMermaidDiagram(parsed!, estimateTextWidth);
    const byId = new Map(layout.nodes.map((n) => [n.node.id, n]));

    // Longest-path layering puts F strictly below G so E->F routes through a bypass lane at rank 5
    expect(byId.get("E")!.rank).toBe(4);
    expect(byId.get("G")!.rank).toBe(5);
    expect(byId.get("F")!.rank).toBe(6);
    expect(byId.get("H")!.rank).toBe(7);

    // Every node pair must have non-overlapping bounding boxes
    for (let i = 0; i < layout.nodes.length; i++) {
      for (let j = i + 1; j < layout.nodes.length; j++) {
        const a = layout.nodes[i];
        const b = layout.nodes[j];
        const overlapX = Math.abs(a.x - b.x) < (a.width + b.width) / 2 - 1;
        const overlapY = Math.abs(a.y - b.y) < (a.height + b.height) / 2 - 1;
        expect(overlapX && overlapY, `${a.node.id} overlaps ${b.node.id}`).toBe(false);
      }
    }

    // Bypass label pill on E->F must not overlap node G
    const layoutEF = layout.edges.find((e) => e.edge.from === "E" && e.edge.to === "F")!;
    const nodeG = byId.get("G")!;
    expect(layoutEF.points.length).toBeGreaterThanOrEqual(3);
    expect(layoutEF.labelPos).toBeDefined();
    const lp = layoutEF.labelPos!;
    const ls = layoutEF.labelSize!;
    const labelHitsG =
      Math.abs(lp.x - nodeG.x) < (ls.width + nodeG.width) / 2 &&
      Math.abs(lp.y - nodeG.y) < (ls.height + nodeG.height) / 2;
    expect(labelHitsG).toBe(false);

    // Side-exiting label pill on E->G must sit cleanly below the diamond E without touching its diagonal
    const layoutEG = layout.edges.find((e) => e.edge.from === "E" && e.edge.to === "G")!;
    const layoutNodeE = byId.get("E")!;
    expect(layoutEG.labelPos!.y - layoutEG.labelSize!.height / 2).toBeGreaterThanOrEqual(
      layoutNodeE.y + layoutNodeE.height / 2,
    );
  });

  it("supports LR/BT/RL directions, subgraphs, cycles, and stateDiagram-v2", () => {
    const lr = layoutMermaidDiagram(
      parseMermaidDiagram(`flowchart LR
        subgraph Backend [Core Pipeline]
          A([Start]) --> B[(DB)]
          B -. "retry" .-> A
        end
        B ==>|ok| C((Done))`)!,
      estimateTextWidth,
    );
    expect(lr.subgraphs).toHaveLength(1);
    expect(lr.subgraphs[0].subgraph.title).toBe("Core Pipeline");
    expect(lr.edges.some((e) => e.isBackEdge)).toBe(true);
    const a = lr.nodes.find((n) => n.node.id === "A")!;
    const c = lr.nodes.find((n) => n.node.id === "C")!;
    expect(c.x).toBeGreaterThan(a.x);

    const state = parseMermaidDiagram(`stateDiagram-v2
      [*] --> Idle
      Idle --> Running : start
      Running --> [*] : done`);
    expect(state?.kind).toBe("state");
    expect(state?.nodes.some((n) => n.shape === "state-start")).toBe(true);
    expect(state?.nodes.some((n) => n.shape === "state-end")).toBe(true);
    const stateLayout = layoutMermaidDiagram(state!, estimateTextWidth);
    expect(stateLayout.edges).toHaveLength(3);
  });

  it("detects explicit mermaid tags and untagged flowchart blocks without touching normal code", () => {
    expect(detectMermaidDiagram(CHORD_FLOWCHART, "mermaid")).toBe("flowchart");
    expect(detectMermaidDiagram(CHORD_FLOWCHART, undefined)).toBe("flowchart");
    expect(detectMermaidDiagram("const x = 1;", "ts")).toBeNull();
    expect(detectMermaidDiagram("flowchart TD\n  A --> B", "markdown")).toBeNull();
  });
});

describe("MermaidDiagram in MdBlock", () => {
  it("renders fenced mermaid, toggles Diagram/Source, and opens expandable lightbox", () => {
    render(<MdBlock>{`\`\`\`mermaid\n${CHORD_FLOWCHART}\n\`\`\``}</MdBlock>);

    expect(screen.getByText("Flowchart · TD")).toBeTruthy();
    const svg = screen.getByRole("img", { name: "Flowchart diagram" });
    expect(svg.textContent).toContain("2. 每按一键 (<1ms 音节图)");
    expect(svg.textContent).toContain("对了：空格上屏");
    expect(svg.textContent).toContain("某段错了：一动纠正");

    // Toggle to Source and back
    fireEvent.click(screen.getByRole("button", { name: "Source" }));
    expect(screen.queryByRole("img", { name: "Flowchart diagram" })).toBeNull();
    expect(screen.getByText(/flowchart TD/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Diagram" }));
    expect(screen.getByRole("img", { name: "Flowchart diagram" })).toBeTruthy();

    // Expand fullscreen lightbox & zoom controls
    fireEvent.click(screen.getByRole("button", { name: "Expand diagram" }));
    const dialog = within(screen.getByRole("dialog", { name: "Flowchart · TD" }));
    expect(dialog.getByText("100%")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Zoom in" }));
    expect(dialog.getByText("120%")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Close diagram" }));
    expect(screen.queryByRole("dialog", { name: "Flowchart · TD" })).toBeNull();
  });

  it("auto-renders bare pasted flowchart TD blocks and falls back cleanly on incomplete mermaid", () => {
    const { rerender } = render(<MdBlock>{CHORD_FLOWCHART}</MdBlock>);
    expect(screen.getByRole("img", { name: "Flowchart diagram" })).toBeTruthy();

    // Incomplete/unparseable mermaid falls back cleanly to plain code block without crashing
    rerender(<MdBlock>{"```mermaid\nflowchart TD\n```"}</MdBlock>);
    expect(screen.queryByRole("img", { name: "Flowchart diagram" })).toBeNull();
    expect(screen.getByText("mermaid")).toBeTruthy();
  });
});
