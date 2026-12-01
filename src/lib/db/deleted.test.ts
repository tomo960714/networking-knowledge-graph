/** Deletes must report when nothing was deleted (never a silent "success"). */
import { describe, expect, it } from "vitest";
import { deleted, type DbClient } from "./client";
import { deletePerson } from "./entries";
import { DataError } from "./errors";

describe("verified deletes", () => {
  it("accepts a delete that removed a row", () => {
    expect(() => deleted({ data: [{ id: "a" }], error: null })).not.toThrow();
  });

  it("throws not_found when no row was deleted (already gone or hidden by RLS)", () => {
    for (const data of [[], null]) {
      try {
        deleted({ data, error: null });
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(DataError);
        expect((error as DataError).kind).toBe("not_found");
      }
    }
  });

  it("deletePerson asks for the deleted id back and fails when none comes back", async () => {
    const calls: string[] = [];
    const stub = (data: unknown[]) =>
      ({
        from: (table: string) => ({
          delete: () => ({
            eq: (column: string, value: string) => ({
              select: async (columns: string) => {
                calls.push(`${table}.${column}=${value} select ${columns}`);
                return { data, error: null };
              },
            }),
          }),
        }),
      }) as unknown as DbClient;

    await expect(deletePerson(stub([{ id: "p1" }]), "p1")).resolves.toBeUndefined();
    await expect(deletePerson(stub([]), "p1")).rejects.toMatchObject({ kind: "not_found" });
    expect(calls).toEqual(["people.id=p1 select id", "people.id=p1 select id"]);
  });
});
