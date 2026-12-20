'use strict';

// Relaxing mutants of the database rules of the movement nodes, for
// movementRulesMutation.js. Pure (no I/O).
//
// A site is a `.write` or `.validate` rule under /departures or /arrivals
// (the node itself, every field, nested fields and the $other catch-all).
// A mutant replaces one part of a site's expression by `true`, which can
// only make the rules accept more:
//  - whole:     the whole expression (also a literal false, e.g. $other);
//  - conjunct:  an operand of `&&`, at any nesting depth;
//  - branch:    a branch of `cond ? a : b`;
//  - required:  one name dropped from `newData.hasChildren([...])`.
// Only parts in a positive position are replaced: not under a `!`, not in
// the condition of `?:`, not inside a comparison or call. An operand of `||`
// is not replaced on its own: that makes the whole `||` true, which is the
// mutant of the `||` itself (its parent's operand or the whole expression).
// The expressions are parsed with acorn and replaced by source range, so
// every mutant is valid rules syntax.

const acorn = require('acorn');

const MOVEMENT_NODES = ['departures', 'arrivals'];
const RULE_KEYS = ['.write', '.validate'];

function parseRule(expression) {
  const node = acorn.parseExpressionAt(expression, 0, { ecmaVersion: 2020, preserveParens: true });
  if (expression.slice(node.end).trim() !== '') {
    throw new SyntaxError(`Trailing text after the rule expression: ${expression}`);
  }
  return node;
}

/**
 * The `.write` and `.validate` rules under /departures and /arrivals of a
 * built rules object ({rules: {...}}), as [{site, path, expression}]: site is
 * the slash-joined path ('departures/$departure_id/mtow/.validate'),
 * expression a string or a boolean.
 */
function movementRuleSites(rulesObject) {
  const sites = [];
  const walk = (node, path) => {
    Object.keys(node).forEach(key => {
      const value = node[key];
      if (RULE_KEYS.includes(key)) {
        sites.push({ site: [...path, key].join('/'), path: [...path, key], expression: value });
      } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        walk(value, [...path, key]);
      }
    });
  };
  MOVEMENT_NODES.forEach(name => {
    if (rulesObject.rules && rulesObject.rules[name]) {
      walk(rulesObject.rules[name], [name]);
    }
  });
  return sites;
}

const isLogical = (node, operator) => node && node.type === 'LogicalExpression' && node.operator === operator;

const isTrueLiteral = node => node.type === 'Literal' && node.value === true;

function isHasChildrenList(node) {
  return node.type === 'CallExpression'
    && node.callee.type === 'MemberExpression'
    && !node.callee.computed
    && node.callee.property.name === 'hasChildren'
    && node.arguments.length === 1
    && node.arguments[0].type === 'ArrayExpression';
}

const unwrap = node => (node.type === 'ParenthesizedExpression' ? unwrap(node.expression) : node);

// The nodes in a positive position, each with its kind (see above). A
// parenthesised part is replaced with its parentheses. `a && b && c` is one
// chain: its operands are a, b and c, not the unparenthesised `a && b`.
function positiveParts(root) {
  const parts = [];
  const visit = (node, parent, positive) => {
    const expression = unwrap(node);
    const isChainLink = node === expression && isLogical(expression, '&&') && isLogical(parent, '&&');
    // Under `!!` the part is true exactly when the negations are: the
    // mutant of the outer part covers it.
    const isNegated = parent && parent.type === 'UnaryExpression';
    if (positive && !isLogical(parent, '||') && !isChainLink && !isNegated && !isTrueLiteral(expression)) {
      let kind = 'whole';
      if (isLogical(parent, '&&')) {
        kind = 'conjunct';
      } else if (parent && parent.type === 'ConditionalExpression') {
        kind = 'branch';
      }
      parts.push({ node, expression, kind });
    }
    if (expression.type === 'LogicalExpression') {
      visit(expression.left, expression, positive);
      visit(expression.right, expression, positive);
    } else if (expression.type === 'UnaryExpression' && expression.operator === '!') {
      visit(expression.argument, expression, !positive);
    } else if (expression.type === 'ConditionalExpression') {
      visit(expression.consequent, expression, positive);
      visit(expression.alternate, expression, positive);
    }
  };
  visit(root, null, true);
  return parts;
}

const replaceRange = (text, start, end, replacement) => text.slice(0, start) + replacement + text.slice(end);

/**
 * The relaxing mutants of one rule expression, as
 * [{kind, conjunct, occurrence, mutated}]: conjunct is the source text that
 * was replaced (or the name dropped from hasChildren), occurrence counts
 * equal texts of the same kind in this expression (1-based, in source
 * order), mutated the new expression (a string, or true).
 */
function relaxingMutants(expression) {
  if (expression === true) {
    return [];
  }
  if (typeof expression === 'boolean') {
    return [{ kind: 'whole', conjunct: String(expression), occurrence: 1, mutated: true }];
  }
  if (typeof expression !== 'string') {
    throw new TypeError(`A rule must be a string or a boolean: ${JSON.stringify(expression)}`);
  }
  const root = parseRule(expression);
  const mutants = [];
  const seen = new Set();
  const counts = new Map();
  const add = (kind, conjunct, mutated) => {
    const text = mutated === 'true' ? true : mutated;
    const key = String(text);
    if (seen.has(key) || text === expression) {
      return;
    }
    seen.add(key);
    const countKey = `${kind}\u0000${conjunct}`;
    const occurrence = (counts.get(countKey) || 0) + 1;
    counts.set(countKey, occurrence);
    mutants.push({ kind, conjunct, occurrence, mutated: text });
  };
  positiveParts(root).forEach(({ node, expression: part, kind }) => {
    const source = expression.slice(node.start, node.end);
    add(kind, kind === 'whole' ? '<whole>' : source, replaceRange(expression, node.start, node.end, 'true'));
    if (isHasChildrenList(part)) {
      const list = part.arguments[0];
      list.elements.forEach((element, index) => {
        const rest = list.elements.filter((_, other) => other !== index)
          .map(other => expression.slice(other.start, other.end));
        add('required', expression.slice(element.start, element.end),
          replaceRange(expression, list.start, list.end, `[${rest.join(', ')}]`));
      });
    }
  });
  return mutants;
}

// The identity of a mutant in reports and the allowlist.
const mutantKey = ({ site, kind, conjunct, occurrence }) =>
  `${site} | ${kind} | ${conjunct}${occurrence > 1 ? ` #${occurrence}` : ''}`;

/**
 * Every relaxing mutant of the movement rules of a built rules object, as
 * [{id, key, site, path, kind, conjunct, occurrence, original, mutated}].
 */
function generateMutants(rulesObject) {
  const mutants = [];
  movementRuleSites(rulesObject).forEach(({ site, path, expression }) => {
    relaxingMutants(expression).forEach(mutant => {
      const entry = { site, path, original: expression, ...mutant };
      mutants.push({ id: mutants.length, key: mutantKey(entry), ...entry });
    });
  });
  return mutants;
}

/** A deep copy of the rules object with the mutant's site replaced. */
function applyMutant(rulesObject, mutant) {
  const copy = JSON.parse(JSON.stringify(rulesObject));
  let node = copy.rules;
  mutant.path.slice(0, -1).forEach(key => {
    node = node[key];
  });
  const ruleKey = mutant.path[mutant.path.length - 1];
  if (node[ruleKey] !== mutant.original) {
    throw new Error(`Site ${mutant.site} does not hold the mutated rule`);
  }
  node[ruleKey] = mutant.mutated;
  return copy;
}

/**
 * Whether an allowlist entry ({site, kind?, conjunct, occurrence?,
 * variants?, reason}) covers a mutant of a variant.
 */
function isAllowed(entry, mutant, variantName) {
  return entry.site === mutant.site
    && entry.conjunct === mutant.conjunct
    && (entry.kind === undefined || entry.kind === mutant.kind)
    && (entry.occurrence === undefined || entry.occurrence === mutant.occurrence)
    && (entry.variants === undefined || entry.variants.includes(variantName));
}

/**
 * The allowlist entry that excuses a mutant with the given run status, or
 * null. Only a mutant that survived (no case probes its condition) can be
 * equivalent. A killed one needs no entry, and a red one (its rules accept
 * a case the domain accepts though the original rules reject it) is a gap
 * of the domain that no entry excuses.
 */
function allowlistEntryFor(allowlist, mutant, variantName, status) {
  if (status !== 'survived') {
    return null;
  }
  return allowlist.find(entry => isAllowed(entry, mutant, variantName)) || null;
}

/**
 * The verdict of a mutation run. results: [{variant, disagreements,
 * entries}], entries with {status, allowed} and the mutant's site, kind,
 * conjunct and occurrence. Fails on
 *  - disagreements: cases where the original rules (written over REST, as
 *    the mutants are) and the domain disagree; the mutants would be
 *    measured against another set of rejected cases than the parity run's;
 *  - failing: mutants neither killed nor excused (every red one);
 *  - unused: allowlist entries that excuse no surviving mutant in any
 *    variant, judged only when every variant ran (`complete`); a stale
 *    entry could later hide a new survivor at the same conjunct.
 */
function mutationVerdict(results, allowlist, { complete }) {
  const entries = results.flatMap(result => result.entries);
  const disagreements = results.flatMap(result =>
    result.disagreements.map(disagreement => ({ variant: result.variant, ...disagreement })));
  const failing = entries.filter(entry => entry.status !== 'killed' && !entry.allowed);
  const unused = complete
    ? allowlist.filter(item => !entries.some(entry => entry.allowed && isAllowed(item, entry, entry.variant)))
    : [];
  return {
    ok: disagreements.length === 0 && failing.length === 0 && unused.length === 0,
    disagreements,
    failing,
    unused,
  };
}

/**
 * Checks an allowlist: every entry names a site and a conjunct and gives a
 * written reason. Returns a list of problems (empty when valid).
 */
function checkAllowlist(entries) {
  const problems = [];
  entries.forEach((entry, index) => {
    const label = `allowlist entry ${index}`;
    if (typeof entry.site !== 'string' || !/\/\.(write|validate)$/.test(entry.site)) {
      problems.push(`${label}: site must name a .write or .validate rule`);
    }
    if (typeof entry.conjunct !== 'string' || entry.conjunct === '') {
      problems.push(`${label}: conjunct is missing`);
    }
    if (typeof entry.reason !== 'string' || entry.reason.trim().length < 40) {
      problems.push(`${label}: needs a written reason why the mutant is equivalent`);
    }
    if (entry.variants !== undefined && (!Array.isArray(entry.variants) || entry.variants.length === 0)) {
      problems.push(`${label}: variants must be a non-empty list when given`);
    }
  });
  return problems;
}

module.exports = {
  movementRuleSites,
  relaxingMutants,
  generateMutants,
  applyMutant,
  mutantKey,
  isAllowed,
  allowlistEntryFor,
  mutationVerdict,
  checkAllowlist,
  parseRule,
};
