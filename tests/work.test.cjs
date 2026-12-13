const {test} = require("node:test");
const assert = require("node:assert/strict");
const {calibrated} = require("../viewer/work.js");
test("calibration interpolates within the measured interval only", () => {
  const points = [{rps:10,p95:20,fail:0},{rps:30,p95:80,fail:0.2}];
  assert.equal(calibrated(points,10).source,"Measured");
  assert.deepEqual(calibrated(points,20),{source:"Interpolated",p95:50,fail:.1});
  for (const rate of [1,31]) assert.equal(calibrated(points,rate),null);
  assert.equal(calibrated(undefined,10),null);
});
