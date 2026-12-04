// The runways a PPR request lets the pilot choose from, where the aerodrome
// has runways of more than one type (aerodrome.runways[].type: 'A' for
// asphalt, 'G' for grass), e.g. Langenthal with the asphalt runway 05/23 and
// the grass runway 05R/23L: one choice per type, in the order of the
// runways, with the names of its runways. Elsewhere the type leaves nothing
// to choose: none.
//
// Plain CommonJS: used by the app (src/modules/ppr/runways.ts) and by
// tasks/generatePprConfig.js, which writes the choices for the functions, so
// that both offer the same.
function getRunwayChoices(runways) {
  const choices = [];
  (runways || []).forEach(runway => {
    let choice = choices.find(candidate => candidate.type === runway.type);
    if (!choice) {
      choice = { type: runway.type, runways: [] };
      choices.push(choice);
    }
    choice.runways.push(runway.name);
  });
  return choices.length > 1 ? choices : [];
}

module.exports = getRunwayChoices;
