-- name: CreateGame :one
INSERT INTO games (
    title, description, gm_user_id, genre, start_date, end_date,
    recruitment_deadline, max_players, is_anonymous, auto_accept_audience, max_conversation_participants, portrait_avatars, banner_url,
    common_room_open_day, common_room_open_time, common_room_close_day, common_room_close_time, schedule_timezone,
    scoreboard_enabled,
    -- Required by the application on every new game (req 5), though the column
    -- stays nullable so pre-community games remain valid. See the migration.
    -- character_sheet is left to its column DEFAULT ('{}', the default
    -- layout). A GM customises it afterwards via UpdateGameCharacterSheet.
    community_id
) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
    $14, $15, $16, $17, $18, $19, $20
) RETURNING *;

-- name: GetGame :one
-- Soft-deleted games are treated as absent here, and this is the load-bearing
-- filter: GameMiddleware and every resource route that resolves its game go
-- through this query, so a deleted game 404s everywhere by default.
SELECT * FROM games WHERE id = $1 AND deleted_at IS NULL;

-- name: GetGamesByGM :many
SELECT * FROM games WHERE gm_user_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC;

-- name: GetGamesByUser :many
SELECT g.*, gp.role as user_role, u.username as gm_username
FROM games g
JOIN game_participants gp ON g.id = gp.game_id
JOIN users u ON g.gm_user_id = u.id
WHERE gp.user_id = $1 AND gp.status = 'active' AND g.deleted_at IS NULL
ORDER BY g.updated_at DESC;

-- name: UpdateGameState :one
UPDATE games
SET state = $2, updated_at = NOW()
WHERE id = $1
RETURNING *;

-- name: UpdateGame :one
UPDATE games
SET title = $2, description = $3, genre = $4, start_date = $5,
    end_date = $6, recruitment_deadline = $7, max_players = $8,
    is_anonymous = $9, auto_accept_audience = $10, max_conversation_participants = $11, portrait_avatars = $12,
    banner_url = COALESCE($13, banner_url),
    -- Preserve-on-absent, like banner_url above and for the same reason: the
    -- caller passes a *int32 it can leave nil. It is NOT part of the full
    -- replace, because an edit that omitted it would otherwise NULL the
    -- community -- and a game with no community is one no ban can reach.
    -- The setup-only rule (decision 4) is enforced in the service, not here.
    community_id = COALESCE(sqlc.narg('community_id')::integer, games.community_id),
    common_room_open_day = $14, common_room_open_time = $15,
    common_room_close_day = $16, common_room_close_time = $17,
    schedule_timezone = $18,
    scoreboard_enabled = $19,
    -- character_sheet is deliberately not here: the layout is written only by
    -- UpdateGameCharacterSheet, so a settings save can never reset it. The
    -- same goes for scoreboard and UpdateGameScoreboard.
    updated_at = NOW()
WHERE id = $1
RETURNING *;

-- name: UpdateGameBannerURL :one
UPDATE games
SET banner_url = $2, updated_at = NOW()
WHERE id = $1
RETURNING *;

-- name: SoftDeleteGame :one
-- Marks a game deleted, in any state. Nothing else changes, so restoring is a
-- single column flip (see the soft_delete_games migration).
--
-- The permission rule (primary GM, or an admin in admin mode) is part of the
-- WHERE, so checking and writing are one atomic statement. No row means the
-- game is missing, already deleted, or not the caller's to delete; the service
-- tells those apart only on that failure path.
UPDATE games
SET deleted_at = NOW(), deleted_by_user_id = sqlc.arg(deleted_by_user_id)
WHERE id = sqlc.arg(id)
  AND deleted_at IS NULL
  AND (gm_user_id = sqlc.arg(deleted_by_user_id) OR sqlc.arg(is_admin_mode)::bool)
RETURNING title, state;

-- name: GetGameParticipants :many
SELECT gp.*, u.username, u.avatar_url
FROM game_participants gp
JOIN users u ON gp.user_id = u.id
WHERE gp.game_id = $1 AND gp.status = 'active'
ORDER BY gp.joined_at;

-- name: AddGameParticipant :one
INSERT INTO game_participants (game_id, user_id, role)
VALUES ($1, $2, $3)
ON CONFLICT (game_id, user_id) DO UPDATE
SET role = EXCLUDED.role,
    status = 'active',
    removed_at = NULL,
    removed_by_user_id = NULL,
    is_former_player = game_participants.is_former_player,
    joined_at = NOW()
WHERE game_participants.status != 'active'
RETURNING *;

-- name: UpdateParticipantStatus :one
UPDATE game_participants
SET status = $3
WHERE game_id = $1 AND user_id = $2
RETURNING *;

-- name: RemoveGameParticipant :exec
DELETE FROM game_participants
WHERE game_id = $1 AND user_id = $2;

-- name: GetParticipantRole :one
SELECT role FROM game_participants
WHERE game_id = $1 AND user_id = $2 AND status = 'active';

-- name: IsUserInGame :one
SELECT EXISTS(
    SELECT 1 FROM game_participants
    WHERE game_id = $1 AND user_id = $2 AND status = 'active'
);

-- name: GetGameParticipantCount :one
SELECT game_filled_player_slots(sqlc.arg(game_id)::int)::bigint AS count;

-- name: GetGameWithDetails :one
-- Joins the owning community's name and slug so a game surface can label and
-- link its community without a second request.
--
-- LEFT JOIN, not inner: a game predating communities has community_id NULL
-- (req 5) and must still resolve here. Both columns come back NULL for those,
-- which the caller renders as no community section rather than a placeholder.
SELECT
    g.*,
    u.username as gm_username,
    c.name as community_name,
    c.slug as community_slug,
    game_filled_player_slots(g.id)::bigint as current_players
FROM games g
LEFT JOIN users u ON g.gm_user_id = u.id
LEFT JOIN communities c ON c.id = g.community_id
WHERE g.id = $1 AND g.deleted_at IS NULL;

-- name: CanUserJoinGame :one
SELECT
    CASE
        WHEN g.state != 'recruitment' THEN 'game_not_recruiting'
        WHEN g.recruitment_deadline IS NOT NULL AND g.recruitment_deadline < NOW() THEN 'deadline_passed'
        WHEN game_filled_player_slots(g.id) >= g.max_players THEN 'game_full'
        WHEN EXISTS(SELECT 1 FROM game_participants gp WHERE gp.game_id = $1 AND gp.user_id = $2 AND gp.status = 'active') THEN 'already_joined'
        ELSE 'can_join'
    END as join_status
FROM games g
WHERE g.id = $1 AND g.deleted_at IS NULL;

-- Player Management Queries

-- name: RemoveParticipant :exec
UPDATE game_participants
SET removed_at = NOW(),
    removed_by_user_id = $3,
    status = 'removed'
WHERE game_id = $1 AND user_id = $2 AND removed_at IS NULL;

-- name: AddParticipantWithRole :one
INSERT INTO game_participants (game_id, user_id, role, status)
VALUES ($1, $2, $3, 'active')
ON CONFLICT (game_id, user_id) DO UPDATE
SET removed_at = NULL,
    removed_by_user_id = NULL,
    status = 'active',
    role = EXCLUDED.role,
    joined_at = NOW()
WHERE game_participants.removed_at IS NOT NULL
RETURNING *;

-- name: GetActiveParticipants :many
SELECT gp.*, u.username, u.email
FROM game_participants gp
JOIN users u ON gp.user_id = u.id
WHERE gp.game_id = $1 AND gp.removed_at IS NULL AND gp.status = 'active'
ORDER BY gp.joined_at;

-- name: CheckParticipantExists :one
SELECT EXISTS(
    SELECT 1 FROM game_participants
    WHERE game_id = $1 AND user_id = $2 AND removed_at IS NULL AND status = 'active'
);

-- name: RestoreParticipant :one
UPDATE game_participants
SET removed_at = NULL,
    removed_by_user_id = NULL,
    status = 'active'
WHERE game_id = $1 AND user_id = $2 AND removed_at IS NOT NULL
RETURNING *;

-- Audience Participation Queries

-- name: GetGameAutoAcceptAudience :one
SELECT auto_accept_audience FROM games WHERE id = $1 AND deleted_at IS NULL;

-- name: UpdateGameCharacterSheet :one
-- The Character Sheet editor's write. Replaces the whole document: the service
-- validates it first, and the editor always sends the complete layout.
UPDATE games
SET character_sheet = $2, updated_at = NOW()
WHERE id = $1
RETURNING *;

-- name: UpdateGameScoreboard :one
-- The Scoreboard tab's write. Replaces the whole config: the service validates
-- it first, and the editor always sends all of it.
UPDATE games
SET scoreboard = $2, updated_at = NOW()
WHERE id = $1
RETURNING *;

-- name: UpdateGameAutoAcceptAudience :exec
UPDATE games
SET auto_accept_audience = $2, updated_at = NOW()
WHERE id = $1;

-- name: DisableAnonymousMode :exec
UPDATE games
SET is_anonymous = false, updated_at = NOW()
WHERE id = $1;

-- name: CreateAudienceApplication :one
INSERT INTO game_participants (game_id, user_id, role, status)
VALUES ($1, $2, 'audience', $3)
ON CONFLICT (game_id, user_id) DO UPDATE
SET removed_at = NULL,
    removed_by_user_id = NULL,
    status = EXCLUDED.status,
    role = 'audience',
    joined_at = NOW()
WHERE game_participants.removed_at IS NOT NULL OR game_participants.status = 'removed'
RETURNING *;

-- name: ListAudienceMembers :many
SELECT gp.*, u.username, u.email
FROM game_participants gp
JOIN users u ON gp.user_id = u.id
WHERE gp.game_id = $1 AND gp.role = 'audience' AND gp.status = 'active'
ORDER BY gp.joined_at;

-- name: CheckAudienceAccess :one
-- A soft-deleted game grants no one access. The filter wraps both branches: a
-- co-GM or audience member is a game_participants row, which outlives the game.
SELECT EXISTS(SELECT 1 FROM games g WHERE g.id = sqlc.arg(game_id)::int AND g.deleted_at IS NULL)
AND (
    EXISTS(
        SELECT 1 FROM game_participants
        WHERE game_id = sqlc.arg(game_id)::int AND user_id = sqlc.arg(user_id)::int
          AND role IN ('audience', 'co_gm') AND status = 'active'
    ) OR EXISTS(
        SELECT 1 FROM games g2
        WHERE g2.id = sqlc.arg(game_id)::int AND g2.gm_user_id = sqlc.arg(user_id)::int
          AND g2.deleted_at IS NULL
    )
);

-- Co-GM Management Queries

-- name: UpdateParticipantRole :one
UPDATE game_participants
SET role = $3
WHERE game_id = $1 AND user_id = $2 AND status = 'active'
RETURNING *;

-- name: TransitionParticipantToAudience :one
UPDATE game_participants
SET role = 'audience', is_former_player = TRUE
WHERE game_id = $1 AND user_id = $2 AND status = 'active'
RETURNING *;

-- name: GetParticipantByGameAndUser :one
SELECT gp.*, u.username, u.email
FROM game_participants gp
JOIN users u ON gp.user_id = u.id
WHERE gp.game_id = $1 AND gp.user_id = $2 AND gp.status = 'active';

-- name: CountCoGMsInGame :one
SELECT COUNT(*) FROM game_participants
WHERE game_id = $1 AND role = 'co_gm' AND status = 'active';

-- name: GetGameCoGMs :many
SELECT user_id FROM game_participants
WHERE game_id = $1 AND role = 'co_gm' AND status = 'active';
