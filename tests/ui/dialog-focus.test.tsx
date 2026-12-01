// @vitest-environment jsdom
/** Dialogs opened from state (not a Radix trigger) give focus back to the opener on close. */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

function StateDialog() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open dialog</button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Dialog</DialogTitle>
          <DialogDescription>Body</DialogDescription>
          <input aria-label="Name" autoFocus />
        </DialogContent>
      </Dialog>
    </>
  );
}

function StateAlert() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Delete</button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogTitle>Sure?</AlertDialogTitle>
          <AlertDialogDescription>Body</AlertDialogDescription>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

describe("dialog focus return", () => {
  it("returns focus to the opening button after Escape, on every open", async () => {
    const user = userEvent.setup();
    render(<StateDialog />);
    const opener = screen.getByRole("button", { name: "Open dialog" });
    for (let i = 0; i < 2; i++) {
      await user.click(opener);
      expect(await screen.findByRole("dialog")).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByLabelText("Name")); // autoFocus: focused before Radix's open handler
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(opener);
    }
  });

  it("alert dialogs too (Cancel)", async () => {
    const user = userEvent.setup();
    render(<StateAlert />);
    const opener = screen.getByRole("button", { name: "Delete" });
    await user.click(opener);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});
