/**
 * @jest-environment node
 */
'use strict';

const {
  movementRuleSites,
  relaxingMutants,
  generateMutants,
  applyMutant,
  mutantKey,
  isAllowed,
  checkAllowlist,
  allowlistEntryFor,
  mutationVerdict,
} = require('./rulesMutants');
const { emulatorRulesFor } = require('./emulatorRules');
const { loadVariant, deployedVariantNames } = require('../../functions/movements/domain/testing/projectPolicies');
const ALLOWLIST = require('./movementRulesMutation.allow');

const mutated = expression => relaxingMutants(expression).map(mutant => mutant.mutated);

const builtRules = name => {
  const variant = loadVariant(name);
  return JSON.parse(emulatorRulesFor(variant.rulesConfig, { env: variant.env, project: variant.project }));
};

describe('rulesMutants', () => {
  describe('relaxingMutants', () => {
    it('replaces the whole expression and each operand of an && chain', () => {
      expect(relaxingMutants("newData.isString() && newData.val().length <= 20 && newData.val().length > 0"))
        .toEqual([
          { kind: 'whole', conjunct: '<whole>', occurrence: 1, mutated: true },
          { kind: 'conjunct', conjunct: 'newData.isString()', occurrence: 1,
            mutated: 'true && newData.val().length <= 20 && newData.val().length > 0' },
          { kind: 'conjunct', conjunct: 'newData.val().length <= 20', occurrence: 1,
            mutated: 'newData.isString() && true && newData.val().length > 0' },
          { kind: 'conjunct', conjunct: 'newData.val().length > 0', occurrence: 1,
            mutated: 'newData.isString() && newData.val().length <= 20 && true' },
        ]);
    });

    it('replaces a literal false by true and leaves true alone', () => {
      expect(relaxingMutants(false)).toEqual([{ kind: 'whole', conjunct: 'false', occurrence: 1, mutated: true }]);
      expect(relaxingMutants(true)).toEqual([]);
      expect(relaxingMutants('true')).toEqual([]);
    });

    it('replaces a comparison or negation standing alone', () => {
      expect(mutated('newData.val() > 0')).toEqual([true]);
      expect(mutated('!data.exists()')).toEqual([true]);
    });

    it('goes into || and parentheses, but replaces no operand of || on its own', () => {
      expect(mutated("a === 1 || (b && c) || d")).toEqual([true, 'a === 1 || (true && c) || d', 'a === 1 || (b && true) || d']);
      expect(mutated("x && (a || b)")).toEqual([true, 'true && (a || b)', 'x && true']);
    });

    it('replaces the branches of ?:, not its condition', () => {
      expect(mutated("x && (c ? a > 1 : b < 2)")).toEqual([
        true, 'true && (c ? a > 1 : b < 2)', 'x && true', 'x && (c ? true : b < 2)', 'x && (c ? a > 1 : true)',
      ]);
    });

    it('replaces nothing under a negation (that would make the rule stricter)', () => {
      expect(mutated("!(a && b) && c")).toEqual([true, 'true && c', '!(a && b) && true']);
      expect(mutated("!!(a && b)")).toEqual([true, '!!(true && b)', '!!(a && true)']);
    });

    it('replaces nothing inside calls or comparisons', () => {
      expect(mutated("newData.val().matches(/^a$/) && root.child('x' + (a && b)).val() === true"))
        .toEqual([true, "true && root.child('x' + (a && b)).val() === true", 'newData.val().matches(/^a$/) && true']);
    });

    it('drops each name from hasChildren', () => {
      expect(relaxingMutants("newData.hasChildren(['a', 'b']) && x").filter(m => m.kind === 'required'))
        .toEqual([
          { kind: 'required', conjunct: "'a'", occurrence: 1, mutated: "newData.hasChildren(['b']) && x" },
          { kind: 'required', conjunct: "'b'", occurrence: 1, mutated: "newData.hasChildren(['a']) && x" },
        ]);
    });

    it('numbers equal conjuncts in source order', () => {
      expect(relaxingMutants('(a && x) || (b && x)').map(m => [m.conjunct, m.occurrence]))
        .toEqual([['<whole>', 1], ['a', 1], ['x', 1], ['b', 1], ['x', 2]]);
    });

    it('refuses text that is no single expression', () => {
      expect(() => relaxingMutants('a && b; c')).toThrow(SyntaxError);
      expect(() => relaxingMutants(1)).toThrow(TypeError);
    });
  });

  describe('on the built rules', () => {
    it.each(deployedVariantNames())('gives valid expressions for every site of %s', name => {
      const rules = builtRules(name);
      const sites = movementRuleSites(rules);
      expect(sites.map(site => site.site)).toEqual(expect.arrayContaining([
        'departures/$departure_id/.write',
        'departures/$departure_id/.validate',
        'departures/$departure_id/$other/.validate',
        'arrivals/$arrival_id/paymentMethod/method/.validate',
      ]));
      const mutants = generateMutants(rules);
      expect(new Set(mutants.map(mutant => mutant.key)).size).toBe(mutants.length);
      // Every site has at least its whole-expression mutant.
      expect(new Set(mutants.map(mutant => mutant.site)).size).toBe(sites.length);
      mutants.filter(mutant => typeof mutant.mutated === 'string')
        .forEach(mutant => expect(() => relaxingMutants(mutant.mutated)).not.toThrow());
    });

    it('applies a mutant to a copy of the rules', () => {
      const rules = builtRules('lsze');
      const mutant = generateMutants(rules).find(m => m.key === 'departures/$departure_id/mtow/.validate | conjunct | newData.val() > 0');
      const copy = applyMutant(rules, mutant);
      expect(copy.rules.departures.$departure_id.mtow['.validate']).toBe('newData.isNumber() && true');
      expect(rules.rules.departures.$departure_id.mtow['.validate']).toBe('newData.isNumber() && newData.val() > 0');
      expect(() => applyMutant(copy, mutant)).toThrow('does not hold the mutated rule');
    });

    it('names a mutant by site, kind and conjunct', () => {
      expect(mutantKey({ site: 's/.write', kind: 'conjunct', conjunct: 'a', occurrence: 2 })).toBe('s/.write | conjunct | a #2');
      expect(mutantKey({ site: 's/.write', kind: 'whole', conjunct: '<whole>', occurrence: 1 })).toBe('s/.write | whole | <whole>');
    });
  });

  describe('the allowlist', () => {
    const mutant = { site: 's/.write', kind: 'conjunct', conjunct: 'a', occurrence: 2 };

    it('matches site and conjunct, and kind, occurrence and variants when given', () => {
      expect(isAllowed({ site: 's/.write', conjunct: 'a' }, mutant, 'lsze')).toBe(true);
      expect(isAllowed({ site: 's/.write', conjunct: 'a', occurrence: 1 }, mutant, 'lsze')).toBe(false);
      expect(isAllowed({ site: 's/.write', conjunct: 'a', kind: 'branch' }, mutant, 'lsze')).toBe(false);
      expect(isAllowed({ site: 's/.write', conjunct: 'a', variants: ['lspv'] }, mutant, 'lsze')).toBe(false);
      expect(isAllowed({ site: 's/.validate', conjunct: 'a' }, mutant, 'lsze')).toBe(false);
    });

    it('needs a site, a conjunct and a written reason', () => {
      expect(checkAllowlist([{ site: 'x', conjunct: '', reason: 'hard to test', variants: [] }])).toEqual([
        'allowlist entry 0: site must name a .write or .validate rule',
        'allowlist entry 0: conjunct is missing',
        'allowlist entry 0: needs a written reason why the mutant is equivalent',
        'allowlist entry 0: variants must be a non-empty list when given',
      ]);
    });

    it('excuses only a mutant that survived, never a red one', () => {
      const entry = { site: 's/.write', conjunct: 'a', reason: 'x' };
      expect(allowlistEntryFor([entry], mutant, 'lsze', 'survived')).toBe(entry);
      expect(allowlistEntryFor([entry], mutant, 'lsze', 'red')).toBeNull();
      expect(allowlistEntryFor([entry], mutant, 'lsze', 'killed')).toBeNull();
      expect(allowlistEntryFor([{ ...entry, conjunct: 'b' }], mutant, 'lsze', 'survived')).toBeNull();
    });

    describe('the verdict of a run', () => {
      const entry = { site: 's/.write', conjunct: 'a', reason: 'x' };
      const other = { site: 's/.write', conjunct: 'b', reason: 'x' };
      const result = (entries, disagreements = []) => ({ variant: 'lsze', disagreements, entries });
      const survived = { ...mutant, variant: 'lsze', status: 'survived', allowed: true };

      it('passes when every mutant is killed or excused and every entry excuses one', () => {
        const verdict = mutationVerdict([result([survived, { ...mutant, status: 'killed', allowed: false }])], [entry],
          { complete: true });
        expect(verdict).toEqual({ ok: true, disagreements: [], failing: [], unused: [] });
      });

      it('fails on a red mutant and on a survivor nobody excuses', () => {
        const red = { ...mutant, variant: 'lsze', status: 'red', allowed: false };
        const open = { ...mutant, conjunct: 'c', variant: 'lsze', status: 'survived', allowed: false };
        const verdict = mutationVerdict([result([survived, red, open])], [entry], { complete: true });
        expect(verdict.ok).toBe(false);
        expect(verdict.failing).toEqual([red, open]);
      });

      it('fails when the original rules and the domain disagree on a case', () => {
        const disagreement = { name: 'x', domain: 'accept', rules: 'reject' };
        const verdict = mutationVerdict([result([survived], [disagreement])], [entry], { complete: true });
        expect(verdict.ok).toBe(false);
        expect(verdict.disagreements).toEqual([{ variant: 'lsze', ...disagreement }]);
      });

      it('fails on an entry that excuses no surviving mutant, when every variant ran', () => {
        const verdict = mutationVerdict([result([survived])], [entry, other], { complete: true });
        expect(verdict.ok).toBe(false);
        expect(verdict.unused).toEqual([other]);
        expect(mutationVerdict([result([survived])], [entry, other], { complete: false }))
          .toEqual({ ok: true, disagreements: [], failing: [], unused: [] });
      });
    });

    it('is valid and names only mutants that exist', () => {
      expect(checkAllowlist(ALLOWLIST)).toEqual([]);
      const all = deployedVariantNames().flatMap(name => generateMutants(builtRules(name)).map(m => ({ ...m, name })));
      ALLOWLIST.forEach(entry => {
        const matches = all.filter(m => isAllowed(entry, m, m.name));
        expect([entry.site, entry.conjunct, matches.length > 0]).toEqual([entry.site, entry.conjunct, true]);
      });
    });
  });
});
