import { expect, test } from "bun:test"
import { generateReviewName } from "../src/contracts/review-names"

test("review names are 2–3 lowercase words, deterministic, and unique against taken names", () => {
  const first = generateReviewName("review-a")
  expect(first).toMatch(/^[a-z]+(-[a-z]+){1,2}$/)
  expect(generateReviewName("review-a")).toBe(first)
  expect(generateReviewName("review-a", [first.toUpperCase()])).not.toBe(first)
  const taken = new Set<string>()
  for (let i = 0; i < 500; i++) {
    const name = generateReviewName(`seed-${i}`, taken)
    expect(taken.has(name)).toBe(false)
    taken.add(name)
  }
  const sizes = new Set([...taken].map((name) => name.split("-").length))
  expect(sizes).toEqual(new Set([2, 3]))
  for (const name of taken) expect(name).not.toMatch(/uncommitted|base|main/)
})
