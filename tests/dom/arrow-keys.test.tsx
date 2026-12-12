import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Pagination } from "@/app/list-ui";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

const press = (key: "ArrowLeft" | "ArrowRight", init: KeyboardEventInit = {}, target: Element = document.body) => fireEvent.keyDown(target, { key, ...init });

test("left and right arrows move one page", () => {
  const onChange = vi.fn();
  render(<Pagination page={2} totalPages={3} onChange={onChange} />);
  press("ArrowLeft");
  press("ArrowRight");
  expect(onChange.mock.calls).toEqual([[1], [3]]);
});

test("nothing happens past the first or last page", () => {
  const onChange = vi.fn();
  const view = render(<Pagination page={1} totalPages={2} onChange={onChange} />);
  press("ArrowLeft");
  view.rerender(<Pagination page={2} totalPages={2} onChange={onChange} />);
  press("ArrowRight");
  expect(onChange).not.toHaveBeenCalled();
});

test("arrows are left alone in fields, with modifiers, while a dialog is open and in a hidden tab", () => {
  const onChange = vi.fn();
  const view = render(<div><input aria-label="検索" /><select aria-label="種別"><option>a</option></select><Pagination page={2} totalPages={3} onChange={onChange} /></div>);
  press("ArrowRight", {}, view.getByLabelText("検索"));
  press("ArrowRight", {}, view.getByLabelText("種別"));
  press("ArrowRight", { metaKey: true });
  press("ArrowLeft", { altKey: true });
  press("ArrowRight", { repeat: true });
  const dialog = document.body.appendChild(document.createElement("div"));
  dialog.setAttribute("role", "dialog");
  press("ArrowRight");
  dialog.remove();
  view.container.firstElementChild!.setAttribute("hidden", "");
  press("ArrowRight");
  expect(onChange).not.toHaveBeenCalled();
});
