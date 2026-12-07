import { useState, useCallback } from 'react';
import type { GameWithDetails, CreateGameRequest } from '../types/games';
import type { GameFormData } from '@/components/games/GameFormFields';
import { convertToISO8601, formatDateTimeLocal } from '../lib/utils/dates';
import { runeLength } from '../lib/utils/runeLength';
import { useUploadGameBanner, useDeleteGameBanner } from './useGameBanner';

// Mirrors minLength on the backend's create/update game bodies. Checked here
// so the GM is told before submitting; the server enforces the same limits.
export const GAME_TITLE_MIN_LENGTH = 3;
export const GAME_DESCRIPTION_MIN_LENGTH = 10;

const BLANK_FORM_DATA: GameFormData = {
  title: '',
  description: '',
  // '' until the GM picks one. Create requires it (req 5); Edit leaves it be,
  // since reassignment is a separate operation.
  community_id: '',
  genre: '',
  max_players: 6,
  recruitment_deadline: '',
  start_date: '',
  end_date: '',
  is_anonymous: false,
  auto_accept_audience: false,
  max_conversation_participants: '',
  portrait_avatars: true,
  scoreboard_enabled: false,
  common_room_open_day: '',
  common_room_open_time: '',
  common_room_close_day: '',
  common_room_close_time: '',
};

export function gameToFormData(game: GameWithDetails): GameFormData {
  return {
    title: game.title || '',
    description: game.description || '',
    // Legacy games have none; '' keeps the picker unselected rather than
    // inventing a community the game does not belong to.
    community_id: game.community_id ?? '',
    genre: game.genre || '',
    max_players: game.max_players || '',
    recruitment_deadline: game.recruitment_deadline ? formatDateTimeLocal(game.recruitment_deadline) : '',
    start_date: game.start_date ? formatDateTimeLocal(game.start_date) : '',
    end_date: game.end_date ? formatDateTimeLocal(game.end_date) : '',
    is_anonymous: game.is_anonymous || false,
    auto_accept_audience: game.auto_accept_audience || false,
    max_conversation_participants: game.max_conversation_participants ?? '',
    portrait_avatars: game.portrait_avatars ?? false,
    scoreboard_enabled: game.scoreboard_enabled ?? false,
    common_room_open_day: game.common_room_open_day ?? '',
    common_room_open_time: game.common_room_open_time ? game.common_room_open_time.slice(0, 5) : '',
    common_room_close_day: game.common_room_close_day ?? '',
    common_room_close_time: game.common_room_close_time ? game.common_room_close_time.slice(0, 5) : '',
  };
}

export interface BuildPayloadResult {
  /**
   * community_id is optional here because this builder serves both create and
   * edit. Create passes requireCommunity and is guaranteed a value; edit omits
   * the key entirely, since reassignment is a separate operation and a legacy
   * game has no community to send.
   */
  payload: (Omit<CreateGameRequest, 'community_id'> & { community_id?: number }) | null;
  error: string | null;
}

export interface UploadPendingBannerCallbacks {
  onSuccess?: () => void;
  onError?: () => void;
}

export function useGameForm(initialData?: GameWithDetails) {
  const [formData, setFormData] = useState<GameFormData>(() =>
    initialData ? gameToFormData(initialData) : { ...BLANK_FORM_DATA }
  );
  // The state the form was opened in, for the unsaved-edit comparison. Held in
  // state rather than recomputed so it survives re-renders, and so Edit's
  // re-hydration effect can move the baseline when it reloads the game — a
  // fresh hydration is not an edit.
  const [initialFormData, setInitialFormData] = useState<GameFormData>(formData);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [pendingBannerFile, setPendingBannerFile] = useState<File | null>(null);
  const [bannerPreviewUrl, setBannerPreviewUrl] = useState<string | null>(null);

  const uploadBanner = useUploadGameBanner();
  const deleteBanner = useDeleteGameBanner();

  const handleChange = useCallback(
    (field: keyof GameFormData, value: string | number | boolean) => {
      setFormData(prev => ({ ...prev, [field]: value }));
    },
    []
  );

  const handleBannerFileSelect = useCallback((file: File) => {
    setBannerPreviewUrl(prev => {
      if (prev) URL.revokeObjectURL(prev);
      return URL.createObjectURL(file);
    });
    setPendingBannerFile(file);
  }, []);

  const discardPendingBanner = useCallback(() => {
    setBannerPreviewUrl(prev => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setPendingBannerFile(null);
  }, []);

  const uploadPendingBanner = useCallback(
    (gameId: number, callbacks: UploadPendingBannerCallbacks) => {
      if (!pendingBannerFile) {
        callbacks.onSuccess?.();
        return;
      }
      uploadBanner.mutate(
        { gameId, file: pendingBannerFile },
        {
          onSuccess: () => {
            setBannerPreviewUrl(prev => {
              if (prev) URL.revokeObjectURL(prev);
              return null;
            });
            setPendingBannerFile(null);
            callbacks.onSuccess?.();
          },
          onError: () => {
            setBannerPreviewUrl(prev => {
              if (prev) URL.revokeObjectURL(prev);
              return null;
            });
            setPendingBannerFile(null);
            callbacks.onError?.();
          },
        }
      );
    },
    [pendingBannerFile, uploadBanner]
  );

  // requireCommunity is opt-in because this builder serves BOTH create and
  // edit. Create requires a community (req 5); edit must not, or a legacy game
  // with no community could never be saved again -- and reassignment is a
  // separate operation regardless.
  const buildApiPayload = useCallback((requireCommunity = false): BuildPayloadResult => {
    if (!formData.title.trim()) {
      return { payload: null, error: 'Game title is required' };
    }
    if (runeLength(formData.title.trim()) < GAME_TITLE_MIN_LENGTH) {
      return { payload: null, error: `Game title must be at least ${GAME_TITLE_MIN_LENGTH} characters` };
    }
    if (!formData.description.trim()) {
      return { payload: null, error: 'Game description is required' };
    }
    if (runeLength(formData.description.trim()) < GAME_DESCRIPTION_MIN_LENGTH) {
      return {
        payload: null,
        error: `Game description must be at least ${GAME_DESCRIPTION_MIN_LENGTH} characters`,
      };
    }
    if (requireCommunity && (formData.community_id === '' || formData.community_id === undefined)) {
      return { payload: null, error: 'Please choose a community for this game' };
    }

    // Sunday is day 0 — use explicit empty-string check so falsy 0 is not treated as absent
    const scheduleFieldsFilled = [
      formData.common_room_open_day,
      formData.common_room_open_time,
      formData.common_room_close_day,
      formData.common_room_close_time,
    ].filter(v => v !== '' && v !== null && v !== undefined).length;

    if (scheduleFieldsFilled > 0 && scheduleFieldsFilled < 4) {
      return {
        payload: null,
        error:
          'Please fill in all schedule fields (open day, open time, close day, and close time) or leave them all blank.',
      };
    }

    const hasSchedule = scheduleFieldsFilled === 4;

    // Timezone is captured from the browser at submission time rather than stored in form state.
    // On re-edit the stored timezone is discarded — the next save uses whatever the GM's browser reports.
    // This is intentional: we assume GMs configure schedules from their home timezone.
    const scheduleTimezone = hasSchedule ? Intl.DateTimeFormat().resolvedOptions().timeZone : undefined;
    if (hasSchedule && !scheduleTimezone) {
      return { payload: null, error: 'Could not detect your timezone. Please try again.' };
    }

    const payload: NonNullable<BuildPayloadResult['payload']> = {
      title: formData.title.trim(),
      description: formData.description.trim(),
      // Omitted when unset: on create this cannot happen (requireCommunity
      // refuses first), and on edit an absent key means "leave the community
      // alone" rather than clearing it -- which is what a legacy game needs.
      ...(formData.community_id === '' ? {} : { community_id: Number(formData.community_id) }),
      genre: formData.genre.trim() || undefined,
      max_players: formData.max_players === '' ? undefined : Number(formData.max_players),
      start_date: convertToISO8601(formData.start_date) || undefined,
      end_date: convertToISO8601(formData.end_date) || undefined,
      recruitment_deadline: convertToISO8601(formData.recruitment_deadline) || undefined,
      is_anonymous: formData.is_anonymous,
      auto_accept_audience: formData.auto_accept_audience,
      // Absent means no limit. Update is a full replace, so omitting it on an
      // edit clears a limit the game had -- which is what '' means here.
      max_conversation_participants:
        formData.max_conversation_participants === '' ? undefined : Number(formData.max_conversation_participants),
      portrait_avatars: formData.portrait_avatars ?? false,
      scoreboard_enabled: formData.scoreboard_enabled ?? false,
      // undefined, not null, when there is no schedule. These are `*T` with
      // omitempty on the Go side, so the wire contract is an ABSENT key; JSON
      // null happens to unmarshal to the same nil pointer, but the generated
      // type spells it `?: T` and undefined is what actually matches.
      common_room_open_day: hasSchedule ? Number(formData.common_room_open_day) : undefined,
      common_room_open_time: hasSchedule ? String(formData.common_room_open_time) : undefined,
      common_room_close_day: hasSchedule ? Number(formData.common_room_close_day) : undefined,
      common_room_close_time: hasSchedule ? String(formData.common_room_close_time) : undefined,
      schedule_timezone: scheduleTimezone,
    };

    return { payload, error: null };
  }, [formData]);

  // Replaces both the form contents and the baseline they are compared against,
  // so re-hydrating an unedited form does not register as dirty.
  const resetFormData = useCallback((next: GameFormData) => {
    setFormData(next);
    setInitialFormData(next);
  }, []);

  // Fills in a default the form chose for itself, moving the baseline for THAT
  // FIELD ONLY so it does not read as a user edit.
  //
  // Not resetFormData({ ...formData, field: value }): that rebases the entire
  // baseline onto current formData, so anything the user had already typed gets
  // absorbed into it and the form stops looking dirty. That is a real bug, not
  // a hypothetical -- callers apply defaults from async data (the community
  // picker waits on a fetch), so a user typing before it resolves silently
  // loses the unsaved-edit guard and can close the form discarding their work.
  // Applying both updates functionally also avoids capturing a stale formData.
  const applySelfDefault = useCallback(
    (field: keyof GameFormData, value: string | number | boolean) => {
      setFormData(prev => ({ ...prev, [field]: value }));
      setInitialFormData(prev => ({ ...prev, [field]: value }));
    },
    []
  );

  return {
    formData,
    setFormData,
    initialFormData,
    resetFormData,
    applySelfDefault,
    handleChange,
    error,
    setError,
    loading,
    setLoading,
    pendingBannerFile,
    bannerPreviewUrl,
    handleBannerFileSelect,
    discardPendingBanner,
    uploadPendingBanner,
    uploadBanner,
    deleteBanner,
    buildApiPayload,
  };
}
