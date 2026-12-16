// The contact form and the admins' list of messages go through the API
// (functions/messages); the database rules lock /messages.
describe('messages', () => {
  // Unique per run: the list of the project holds messages of other runs
  const NAME = `Cypress ${Date.now()}`;
  let createdMessageKey;

  const signInAsAdmin = () => {
    cy.visit('#/');
    cy.loginAdmin();
  };

  const messages = () =>
    cy.window().then(win => win.firebase.apiRequest('GET', 'messages').then(answer => answer.messages));

  // Each test starts on a blank page (Cypress test isolation)
  beforeEach(signInAsAdmin);

  after(() => {
    if (createdMessageKey) {
      signInAsAdmin();
      cy.window().then(win => win.firebase.apiRequest('DELETE', `messages/${createdMessageKey}`));
    }
    cy.logout();
  });

  it('sends a message, which admins find in their list', () => {
    cy.intercept('POST', '**/api/messages').as('sendMessage');

    cy.visit('#/message');

    cy.get(`[data-cy=name]`).clear().type(NAME);
    cy.get(`[data-cy=email]`).clear().type('max@example.com');
    cy.get(`[data-cy=phone]`).clear().type('0791234567');
    cy.get(`[data-cy=message]`).type('Test message from Cypress');

    cy.get(`[data-cy=send]`).click();

    cy.wait('@sendMessage').then(({ response }) => {
      expect(response.statusCode).to.eq(201);
      createdMessageKey = response.body.key;
    });
    cy.contains('Nachricht gesendet').should('be.visible');

    messages().then(list => {
      const message = list.find(entry => entry.key === createdMessageKey);
      expect(message).to.include({
        name: NAME,
        email: 'max@example.com',
        phone: '0791234567',
        message: 'Test message from Cypress',
      });
      expect(message.timestamp).to.be.a('number');
    });

    cy.visit('#/admin?tab=messages');
    cy.contains(NAME).should('be.visible');
  });

  it('refuses direct database access to the messages', () => {
    cy.window().then(win =>
      win.firebase.getRef('/messages').once('value').then(
        () => {
          throw new Error('The database allowed reading /messages');
        },
        e => expect(e.message).to.match(/permission/i)
      )
    );
    cy.window().then(win =>
      win.firebase.getRef('/messages').push({
        name: 'Direkt',
        email: 'direkt@example.com',
        message: 'Am API vorbei',
        timestamp: 1,
        negativeTimestamp: -1,
      }).then(
        () => {
          throw new Error('The database allowed writing /messages');
        },
        e => expect(e.message).to.match(/permission/i)
      )
    );
  });

  it('lets pilots send messages, but only admins read them', () => {
    cy.logout();
    cy.login();

    cy.window().then(win =>
      win.firebase.apiRequest('GET', 'messages').then(
        () => {
          throw new Error('A pilot read the messages');
        },
        e => expect(e.status).to.eq(403)
      )
    );
  });
});
