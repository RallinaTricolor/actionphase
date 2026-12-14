import { test, expect } from '@playwright/test';
import { loginAs } from '../fixtures/auth-helpers';
import { getFixtureGameId } from '../fixtures/game-helpers';
import { MessagingPage } from '../pages/MessagingPage';
import { clickAndWaitForMutation, API } from '../utils/waits';

/**
 * Private conversation participant limit.
 *
 * Fixture game "E2E Test: Conversation Limit" has max_conversation_participants
 * = 3: the sender plus two others. TestPlayer1 plays Limit Char 1; Limit Char
 * 2-4 belong to the other players.
 */
test.describe('@mobile Conversation participant limit', () => {
  test('a player cannot pick more participants than the game allows', async ({ page }) => {
    await loginAs(page, 'PLAYER_1');
    const gameId = await getFixtureGameId(page, 'E2E_CONVERSATION_LIMIT');

    const messaging = new MessagingPage(page);
    await messaging.goto(gameId);
    await messaging.openNewConversationForm();

    await expect(page.getByText('Participants (select up to 2)')).toBeVisible();

    await messaging.selectParticipant('Limit Char 2');
    await messaging.selectParticipant('Limit Char 3');

    // At the cap: the remaining character can no longer be picked.
    await expect(page.getByLabel('Limit Char 4', { exact: false })).toBeDisabled();
    await expect(page.getByLabel('Limit Char 2', { exact: false })).toBeEnabled();

    const title = `Trio ${Date.now()}`;
    await messaging.conversationTitleInput.fill(title);
    await clickAndWaitForMutation(page, messaging.createConversationButton, API.createConversation);
    await expect(page.getByText(title).locator('visible=true').first()).toBeVisible();
  });
});
