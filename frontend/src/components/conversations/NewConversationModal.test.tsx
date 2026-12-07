import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NewConversationModal } from './NewConversationModal';
import type { Character } from '@/types/characters';

vi.mock('@/lib/api', () => ({
  apiClient: { conversations: { createConversation: vi.fn() } },
}));

import { apiClient } from '@/lib/api';
const mockCreate = vi.mocked(apiClient.conversations.createConversation);

function character(overrides: Partial<Character> = {}): Character {
  return {
    id: 1,
    game_id: 7,
    name: 'Char',
    status: 'approved',
    is_active: true,
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2024-01-01T00:00:00Z',
    ...overrides,
  };
}

const mine = character({ id: 10, name: 'Rook' });
const vesper = character({ id: 42, name: 'Vesper' });
const other = character({ id: 43, name: 'Juno' });

function renderModal(props: Partial<Parameters<typeof NewConversationModal>[0]> = {}) {
  return render(
    <NewConversationModal
      gameId={7}
      characters={[mine]}
      allCharacters={[mine, vesper, other]}
      isAnonymous={false}
      onClose={vi.fn()}
      onConversationCreated={vi.fn()}
      {...props}
    />
  );
}

describe('NewConversationModal pre-selected participants', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreate.mockResolvedValue({ data: { id: 99 } } as never);
  });

  it('checks the pre-selected participant', () => {
    renderModal({ initialParticipantIds: [42] });

    expect(screen.getByRole('checkbox', { name: /vesper/i })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /juno/i })).not.toBeChecked();
  });

  it('submits the pre-selected participant alongside the sending character', async () => {
    const user = userEvent.setup({ delay: null });
    const onConversationCreated = vi.fn();
    renderModal({ initialParticipantIds: [42], onConversationCreated });

    await user.type(screen.getByLabelText(/conversation title/i), 'Quiet word');
    await user.click(screen.getByRole('button', { name: 'Create Conversation' }));

    await waitFor(() =>
      expect(mockCreate).toHaveBeenCalledWith(7, {
        title: 'Quiet word',
        character_ids: [10, 42],
      })
    );
    expect(onConversationCreated).toHaveBeenCalledWith(99);
  });

  it('selects the pre-selected participant in the dropdown when the game allows one-on-one only', async () => {
    const user = userEvent.setup({ delay: null });
    renderModal({ initialParticipantIds: [42], maxParticipants: 2 });

    expect(screen.getByLabelText(/participant/i)).toHaveValue('42');

    await user.type(screen.getByLabelText(/conversation title/i), 'Quiet word');
    await user.click(screen.getByRole('button', { name: 'Create Conversation' }));

    await waitFor(() =>
      expect(mockCreate).toHaveBeenCalledWith(7, {
        title: 'Quiet word',
        character_ids: [10, 42],
      })
    );
  });

  describe('participant limit', () => {
    const wren = character({ id: 44, name: 'Wren' });

    it('disables unselected participants once the limit is reached, counting the sender', async () => {
      const user = userEvent.setup({ delay: null });
      // 3 participants = the sender plus 2 others.
      renderModal({ maxParticipants: 3, allCharacters: [mine, vesper, other, wren] });

      expect(screen.getByText('Participants (select up to 2)')).toBeInTheDocument();

      await user.click(screen.getByRole('checkbox', { name: /vesper/i }));
      expect(screen.getByRole('checkbox', { name: /wren/i })).toBeEnabled();
      await user.click(screen.getByRole('checkbox', { name: /juno/i }));

      expect(screen.getByRole('checkbox', { name: /wren/i })).toBeDisabled();
      // Selected ones stay enabled so they can be deselected.
      expect(screen.getByRole('checkbox', { name: /vesper/i })).toBeEnabled();
      expect(screen.getByText(/2 participants selected \(limit 2\)/)).toBeInTheDocument();

      await user.click(screen.getByRole('checkbox', { name: /juno/i }));
      expect(screen.getByRole('checkbox', { name: /wren/i })).toBeEnabled();
    });

    it('sends the sender plus the selected participants up to the limit', async () => {
      const user = userEvent.setup({ delay: null });
      renderModal({ maxParticipants: 3, allCharacters: [mine, vesper, other, wren] });

      await user.type(screen.getByLabelText(/conversation title/i), 'Trio');
      await user.click(screen.getByRole('checkbox', { name: /vesper/i }));
      await user.click(screen.getByRole('checkbox', { name: /wren/i }));
      await user.click(screen.getByRole('button', { name: 'Create Conversation' }));

      await waitFor(() =>
        expect(mockCreate).toHaveBeenCalledWith(7, { title: 'Trio', character_ids: [10, 42, 44] })
      );
    });

    it('blocks creating when a pre-selection already exceeds the limit', async () => {
      const user = userEvent.setup({ delay: null });
      renderModal({
        maxParticipants: 3,
        allCharacters: [mine, vesper, other, wren],
        initialParticipantIds: [42, 43, 44],
      });

      await user.type(screen.getByLabelText(/conversation title/i), 'Crowd');
      expect(screen.getByRole('button', { name: 'Create Conversation' })).toBeDisabled();

      await user.click(screen.getByRole('checkbox', { name: /wren/i }));
      expect(screen.getByRole('button', { name: 'Create Conversation' })).toBeEnabled();
    });

    it('applies no cap when the game has no limit', async () => {
      const user = userEvent.setup({ delay: null });
      renderModal({ allCharacters: [mine, vesper, other, wren] });

      expect(screen.getByText('Participants (select at least 1)')).toBeInTheDocument();
      await user.click(screen.getByRole('checkbox', { name: /vesper/i }));
      await user.click(screen.getByRole('checkbox', { name: /juno/i }));
      expect(screen.getByRole('checkbox', { name: /wren/i })).toBeEnabled();
    });
  });

  it('starts with nothing selected when no pre-selection is given', () => {
    renderModal();
    expect(screen.getByRole('checkbox', { name: /vesper/i })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /juno/i })).not.toBeChecked();
  });

  it('drops a pre-selection that is also the sending character', async () => {
    const user = userEvent.setup({ delay: null });
    // Only one controllable character, so it is auto-selected as the sender.
    renderModal({ characters: [mine], initialParticipantIds: [mine.id, vesper.id] });

    await waitFor(() =>
      expect(screen.getByText(/1 participant selected/i)).toBeInTheDocument()
    );

    await user.type(screen.getByLabelText(/conversation title/i), 'Quiet word');
    await user.click(screen.getByRole('button', { name: 'Create Conversation' }));

    await waitFor(() =>
      expect(mockCreate).toHaveBeenCalledWith(7, {
        title: 'Quiet word',
        character_ids: [10, 42],
      })
    );
  });
});
