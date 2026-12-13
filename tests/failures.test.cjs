const {test} = require("node:test");
const assert = require("node:assert/strict");
const {index, impact, compare} = require("../viewer/failures.js");

const ids = ["screen", "checkout", "reserve", "view", "stock", "job", "mail"];
const edges = [
  ["screen","checkout","http"], ["checkout","reserve","handles"],
  ["reserve","checkout","calls"], ["reserve","stock","writes"],
  ["view","stock","reads"], ["checkout","job","enqueues"], ["job","mail","external"],
  ["view","mail","tests"],
].map(([source,target,kind]) => ({source,target,kind}));
const nodes = ids.map(id => ({id,name:id,kind:id==="screen"?"page":"unit"}));
const idx = index({nodes,edges});
const sys = {costs:[{e:nodes[1],w:0.6,c:{}},{e:nodes[3],w:0.4,c:{}}]};
test("shared table, cyclic links and callers", () => {
  const result = impact(idx,sys,{kind:"table",ids:["stock"]});
  assert.equal(result.affected.length,2);
  assert.deepEqual(result.screens,[nodes[0]]);
  assert.deepEqual(result.rows[0].chain,["checkout","reserve","stock"]);
});
test("read replica excludes writes", () => {
  const result = impact(idx,sys,{kind:"replica",ids:["stock"]});
  assert.deepEqual(result.affected.map(x=>x.e.id),["view"]);
});
test("background failure delays work and ignores test links", () => {
  const {rows} = impact(idx,sys,{kind:"ext",ids:["mail"]});
  const [before,after] = compare(rows,0,100,1,1);
  assert.equal(before.failed,0);
  assert.equal(before.delayed,60);
  assert.equal(after.delayed,0);
});
test("recovery preserves baseline overload", () => {
  const {rows} = impact(idx,sys,{kind:"handler",ids:["reserve"]});
  const [before,after] = compare(rows,0.5,100,0.5,1);
  assert.equal(before.failed,65);
  assert.equal(after.failed,50);
});
test("no recovery keeps the same outcome", () => {
  const {rows} = impact(idx,sys,{kind:"db",ids:["stock"]});
  const [before,after] = compare(rows,0.3,100,1,0);
  assert.deepEqual(before,after);
  assert.equal(before.failed,100);
});
test("the standby cannot restore more traffic than it can carry", () => {
  const {rows} = impact(idx,sys,{kind:"db",ids:["stock"]});
  const [before,after] = compare(rows,0,100,1,0.9,10);
  assert.equal(before.failed,100);
  assert.equal(after.failed,90);
});
