import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { revealsGender } from "../src/content/trivia.ts";

describe("Classic clue lines and gender", () => {
  it("flags pronouns and gendered roles as whole words", () => {
    for (const line of ["He built an ark.", "Her spouse looked back.", "This one's wife was turned to salt.", "A king over Israel.", "Became a widow early."]) {
      assert.equal(revealsGender(line), true, line);
    }
  });

  it("leaves neutral lines alone, including words that only contain a gendered one", () => {
    for (const line of ["Built an ark for a flood.", "Their spouse looked back.", "The theme of the chapter.", "Shepherd of a large flock.", "Ruled over Israel."]) {
      assert.equal(revealsGender(line), false, line);
    }
  });
});
