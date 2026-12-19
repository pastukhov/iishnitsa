/* global http, GATE, CONTROL_URL, output */
const response = http.post(CONTROL_URL + "/control/release/" + GATE, {
  body: "",
});
output.gateReleased = response.ok;
