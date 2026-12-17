describe('settings', () => {
  describe('lock_date', () => {
    before(() => {
      cy.visit('#/');
      cy.loginAdmin();
    });

    after(() => {
      cy.window().then(win => {
        win.firebase.saveSetting('lock-date', null);
      });
      cy.logout();
    });

    it('sets and clears the lock date', () => {
      cy.intercept('PUT', '**/api/settings/lock-date').as('saveLockDate');
      cy.visit('#/admin');

      cy.get(`[data-cy=lock-movements]`).click();

      cy.get(`[data-cy=lock-date]`).click();
      cy.get(`.rdp-day:not(.rdp-disabled) .rdp-day_button`).first().click();
      cy.wait('@saveLockDate');

      cy.window().then(win =>
        win.firebase.loadSetting('lock-date').then(value => {
          expect(value).to.not.be.null;
        })
      );

      cy.get(`[data-cy=lock-date]`).find('button[type=button]').click();
      cy.wait('@saveLockDate');

      cy.window().then(win =>
        win.firebase.loadSetting('lock-date').then(value => {
          expect(value).to.be.null;
        })
      );
    });
  });
});
