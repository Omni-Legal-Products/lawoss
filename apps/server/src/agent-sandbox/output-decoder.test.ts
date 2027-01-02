import { expect, test } from "bun:test";
import { outputDecoder } from "./vm.js";

test("a letter cut between two output chunks is decoded once it is whole, per stream", () => {
  const decode = outputDecoder(), letter = Buffer.from("č"), other = Buffer.from("ž");
  let output = "";
  output += decode.chunk("stdout", Buffer.concat([Buffer.from("re"), letter.subarray(0, 1)]));
  output += decode.chunk("stderr", other.subarray(0, 1));
  output += decode.chunk("stdout", letter.subarray(1));
  output += decode.chunk("stderr", other.subarray(1));
  expect(output + decode.end()).toBe("rečž");
});

test("an unfinished character at the end of the output is replaced, not dropped", () => {
  const decode = outputDecoder();
  expect(decode.chunk("stdout", Buffer.from("č").subarray(0, 1)) + decode.end()).toBe("\uFFFD");
});
