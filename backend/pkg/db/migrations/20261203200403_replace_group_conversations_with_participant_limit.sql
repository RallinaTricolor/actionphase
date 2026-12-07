-- +goose Up
-- Replaces the on/off group-conversation switch with a GM-chosen cap on how
-- many characters a private conversation may name. NULL means no limit.
-- Existing games keep their behaviour: "off" becomes 2, "on" becomes no limit.
ALTER TABLE games ADD COLUMN max_conversation_participants SMALLINT NULL
    CONSTRAINT games_max_conversation_participants_range
    CHECK (max_conversation_participants IS NULL OR max_conversation_participants BETWEEN 2 AND 10);

UPDATE games SET max_conversation_participants = 2 WHERE NOT allow_group_conversations;

ALTER TABLE games DROP COLUMN allow_group_conversations;

-- +goose Down
ALTER TABLE games ADD COLUMN allow_group_conversations BOOLEAN NOT NULL DEFAULT true;

UPDATE games SET allow_group_conversations = false WHERE max_conversation_participants = 2;

ALTER TABLE games DROP COLUMN max_conversation_participants;
