# Design QA — Output View Switcher

## Evidence

- Source visual truth, code state: `D:\Cache\Temp\codex-clipboard-44f72a85-b237-4fa1-9fed-cc8589bc7292.png`
- Source visual truth, visualization state: `D:\Cache\Temp\codex-clipboard-2a4623da-691c-4f80-b324-0d03079bc4af.png`
- Implementation, rendered preview: `D:\AGI\word-to-markdown-0.3.16\output\ui-run-20260803\markflow-output-toggle-preview.png`
- Implementation, Markdown source: `D:\AGI\word-to-markdown-0.3.16\output\ui-run-20260803\markflow-output-toggle-source.png`
- Focused same-image comparison: `D:\AGI\word-to-markdown-0.3.16\output\ui-run-20260803\output-view-state-toggle-comparison.png`
- Source pixels: 109 × 51 and 114 × 54. Implementation pixels/CSS viewport: 1097 × 713 at device scale 1.
- Normalization: each source button and corresponding implementation crop was enlarged with nearest-neighbor sampling and placed in the same 1280 × 760 comparison image. The comparison judges component structure rather than the references' unrelated dark theme.
- State: desktop, light appearance, file tree hidden, default rendered preview plus switched Markdown source.

## Findings

No actionable P0, P1, or P2 mismatch remains for the compact state-toggle requirement.

- The previous two-button segmented control is replaced by one clickable state button.
- The rendered state follows the second reference: label on the left, view/list icon compartment on the right.
- The source state follows the first reference: code icon compartment on the left, label on the right.
- The button uses formal, unambiguous state names: “渲染预览” and “Markdown 源码”.
- The right pane still defaults to rendered preview. Switching changes only the presentation of the current converted Markdown and never exchanges the input/output panes.
- The compact control remains inside the output pane's upper-left control position and does not reduce the content viewport.

## Required Fidelity Surfaces

- Fonts and typography: MarkFlow's existing small-control typography is preserved at 12 px with a 650 weight; the longer formal Markdown label remains readable without truncation.
- Spacing and layout rhythm: the button is 30 px high with a 30 px icon compartment, a 7 px outer radius, and an internal divider matching the references' compact two-part construction.
- Colors and visual tokens: the reference structure is adapted to MarkFlow's light neutral surface; existing border, blue hover/pressed, and focus-ring tokens are retained.
- Image quality and asset fidelity: the control reuses the application's established code and list icon paths; no raster placeholder or unrelated asset was introduced.
- Copy and content: the component is formally described as “输出视图切换器”; current-state and next-action descriptions are exposed through dynamic accessible labels and tooltips.

## Interaction Check

- Confirmed launch/default state displays “渲染预览” and rendered Markdown.
- Clicked the complete button and confirmed it changes to “Markdown 源码”, changes icon/label order, and displays the complete converted Markdown source.
- The toggle is a semantic button, supports keyboard activation, has a visible `:focus-visible` ring, exposes the current state through `aria-pressed`, and announces the next action through a dynamic `aria-label`.
- The existing copy behavior follows the current view and all input/output content remains intact.
- Production build completed successfully.

## Comparison History

1. The earlier implementation used two simultaneously visible buttons (“预览 / 原始文本”). It met the behavior requirement but did not match the requested compact single-state reference.
2. Replaced the pair with one stateful control and changed the copy to the formal terms “渲染预览 / Markdown 源码”.
3. Matched the references' asymmetric state layouts: preview label-left/icon-right, source icon-left/label-right.
4. Post-fix screenshots confirm stable panel layout, correct content switching, readable labels, and consistent component geometry in both states.

final result: passed
