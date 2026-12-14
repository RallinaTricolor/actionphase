import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { gameToFormData, useGameForm } from './useGameForm';
import { makeGameWithDetails } from '@/test-utils/factories';

vi.mock('./useGameBanner', () => ({
  useUploadGameBanner: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  useDeleteGameBanner: () => ({ mutate: vi.fn(), isPending: false }),
}));

describe('useGameForm — buildApiPayload', () => {
  it('returns error when title is empty', () => {
    const { result } = renderHook(() => useGameForm());
    const { payload, error } = result.current.buildApiPayload();
    expect(payload).toBeNull();
    expect(error).toMatch(/title/i);
  });

  it('returns error when description is empty', () => {
    const { result } = renderHook(() => useGameForm());
    act(() => result.current.handleChange('title', 'My Game'));
    const { payload, error } = result.current.buildApiPayload();
    expect(payload).toBeNull();
    expect(error).toMatch(/description/i);
  });

  // Regression: the minimum was checked in UTF-16 units, so a two-emoji title
  // (length 4) passed here and was then rejected by the server, which counts
  // runes. Each emoji is one character.
  it('counts the title minimum in characters, as the server does', () => {
    const { result } = renderHook(() => useGameForm());
    act(() => {
      result.current.handleChange('title', '🐉🐉');
      result.current.handleChange('description', 'A description');
    });
    expect(result.current.buildApiPayload().error).toBe('Game title must be at least 3 characters');

    act(() => result.current.handleChange('title', '🐉🐉🐉'));
    expect(result.current.buildApiPayload().error).toBeNull();
  });

  it('counts the description minimum in characters, as the server does', () => {
    const { result } = renderHook(() => useGameForm());
    act(() => {
      result.current.handleChange('title', 'My Game');
      result.current.handleChange('description', '🐉'.repeat(9));
    });
    expect(result.current.buildApiPayload().error).toBe('Game description must be at least 10 characters');
  });

  it('returns a payload when title and description are set and no schedule', () => {
    const { result } = renderHook(() => useGameForm());
    act(() => {
      result.current.handleChange('title', 'My Game');
      result.current.handleChange('description', 'A description');
    });
    const { payload, error } = result.current.buildApiPayload();
    expect(error).toBeNull();
    expect(payload).not.toBeNull();
    expect(payload!.common_room_open_day).toBeUndefined();
    expect(payload!.common_room_close_day).toBeUndefined();
    expect(payload!.schedule_timezone).toBeUndefined();
  });

  it('treats Sunday (day 0) as a filled schedule field, not absent', () => {
    const { result } = renderHook(() => useGameForm());
    act(() => {
      result.current.handleChange('title', 'My Game');
      result.current.handleChange('description', 'A description');
      result.current.handleChange('common_room_open_day', 0); // Sunday
      result.current.handleChange('common_room_open_time', '10:00');
      // close fields intentionally omitted — should trigger partial error
    });
    const { payload, error } = result.current.buildApiPayload();
    expect(payload).toBeNull();
    expect(error).toMatch(/all schedule fields/i);
  });

  it('returns error for partial schedule (some but not all 4 fields)', () => {
    const { result } = renderHook(() => useGameForm());
    act(() => {
      result.current.handleChange('title', 'My Game');
      result.current.handleChange('description', 'A description');
      result.current.handleChange('common_room_open_day', 6);
      result.current.handleChange('common_room_open_time', '10:00');
      result.current.handleChange('common_room_close_day', 0);
      // close_time intentionally omitted
    });
    const { payload, error } = result.current.buildApiPayload();
    expect(payload).toBeNull();
    expect(error).toMatch(/all schedule fields/i);
  });

  it('builds a full schedule payload when all 4 fields are set', () => {
    const { result } = renderHook(() => useGameForm());
    act(() => {
      result.current.handleChange('title', 'My Game');
      result.current.handleChange('description', 'A description');
      result.current.handleChange('common_room_open_day', 6);
      result.current.handleChange('common_room_open_time', '10:00');
      result.current.handleChange('common_room_close_day', 0);
      result.current.handleChange('common_room_close_time', '22:00');
    });
    const { payload, error } = result.current.buildApiPayload();
    expect(error).toBeNull();
    expect(payload).not.toBeNull();
    expect(payload!.common_room_open_day).toBe(6);
    expect(payload!.common_room_open_time).toBe('10:00');
    expect(payload!.common_room_close_day).toBe(0);
    expect(payload!.common_room_close_time).toBe('22:00');
    expect(payload!.schedule_timezone).toBeTruthy();
  });

  it('omits all schedule fields when they are left blank', () => {
    // Was "sends all nulls". The schedule fields are `*T` with omitempty on the
    // Go side, so the wire contract is an ABSENT key, and the service clears a
    // schedule on `req.CommonRoomOpenDay != nil` -- which JSON null and an
    // omitted key both produce. Behaviour is identical; this now asserts the
    // spelling the generated request type actually declares.
    const { result } = renderHook(() => useGameForm());
    act(() => {
      result.current.handleChange('title', 'My Game');
      result.current.handleChange('description', 'A description');
    });
    const { payload } = result.current.buildApiPayload();
    expect(payload!.common_room_open_day).toBeUndefined();
    expect(payload!.common_room_open_time).toBeUndefined();
    expect(payload!.common_room_close_day).toBeUndefined();
    expect(payload!.common_room_close_time).toBeUndefined();
    expect(payload!.schedule_timezone).toBeUndefined();
  });
});

describe('useGameForm — scoreboard setting', () => {
  const named = (result: { current: ReturnType<typeof useGameForm> }) => act(() => {
    result.current.handleChange('title', 'My Game');
    result.current.handleChange('description', 'A description');
  });

  it('is off for a new game', () => {
    const { result } = renderHook(() => useGameForm());
    named(result);
    expect(result.current.buildApiPayload().payload?.scoreboard_enabled).toBe(false);
  });

  it('sends the change when the GM turns it on', () => {
    const { result } = renderHook(() => useGameForm());
    named(result);
    act(() => result.current.handleChange('scoreboard_enabled', true));
    expect(result.current.buildApiPayload().payload?.scoreboard_enabled).toBe(true);
  });

  // The update replaces every setting, so a form that dropped this would turn
  // the board off whenever anything else about the game was edited.
  it.each([true, false])('carries a saved value of %s through an edit form', (saved) => {
    expect(gameToFormData(makeGameWithDetails({ scoreboard_enabled: saved })).scoreboard_enabled).toBe(saved);
  });
});

describe('useGameForm — conversation participant limit', () => {
  const named = (result: { current: ReturnType<typeof useGameForm> }) => act(() => {
    result.current.handleChange('title', 'My Game');
    result.current.handleChange('description', 'A description');
  });

  it('has no limit for a new game, so the key is absent', () => {
    const { result } = renderHook(() => useGameForm());
    named(result);
    const { payload } = result.current.buildApiPayload();
    expect(payload).not.toHaveProperty('max_conversation_participants', expect.anything());
    expect(payload?.max_conversation_participants).toBeUndefined();
  });

  it('sends the limit the GM sets', () => {
    const { result } = renderHook(() => useGameForm());
    named(result);
    act(() => result.current.handleChange('max_conversation_participants', 4));
    expect(result.current.buildApiPayload().payload?.max_conversation_participants).toBe(4);
  });

  // The update replaces every setting, so a form that dropped this would remove
  // the limit whenever anything else about the game was edited.
  it('carries a saved limit through an edit form', () => {
    expect(gameToFormData(makeGameWithDetails({ max_conversation_participants: 3 })).max_conversation_participants).toBe(3);
  });

  it('reads an absent limit as none', () => {
    expect(gameToFormData(makeGameWithDetails()).max_conversation_participants).toBe('');
  });
});
