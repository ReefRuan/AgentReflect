// Evaluate the installed renderer's data transformations only, using pre-read pages.
import {readFileSync} from "node:fs";
import {inspection} from "../prototype/recipes.js";
const {config, board, pages} = JSON.parse(readFileSync(0, "utf8"));
let next = 0;
const result = await inspection(config, undefined, async () => {
  if (next >= pages.length) throw Error("unavailable source");
  return {A: pages[next++]};
}).show(board);
process.stdout.write(JSON.stringify({fields:result.fields, rows:result.rows}));
