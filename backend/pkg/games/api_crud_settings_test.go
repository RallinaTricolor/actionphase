package games

import (
	"actionphase/pkg/core"
	db "actionphase/pkg/db/services"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
)

// TestGame_MaxConversationParticipants tests that max_conversation_participants
// persists on create and update, that absent means "no limit" (NULL in the DB,
// no key on the wire), and that the 2-10 range is enforced by the schema.
func TestGame_MaxConversationParticipants(t *testing.T) {
	testDB := core.NewTestDatabase(t)
	defer testDB.Close()

	testDB.CleanupTables(t, "games", "sessions", "users")
	defer testDB.CleanupTables(t, "games", "sessions", "users")

	app := core.NewTestApp(testDB.Pool)
	router := setupGameTestRouter(app, testDB)
	fixtures := testDB.SetupFixtures(t)

	accessToken, err := core.CreateTestJWTTokenForUser(app, fixtures.TestUser)
	core.AssertNoError(t, err, "Test token creation should succeed")

	gameService := &db.GameService{DB: testDB.Pool, Logger: app.ObsLogger}
	limit := func(n int16) *int16 { return &n }

	send := func(t *testing.T, method, path string, body any) *httptest.ResponseRecorder {
		t.Helper()
		bodyBytes, _ := json.Marshal(body)
		req := httptest.NewRequest(method, path, bytes.NewBuffer(bodyBytes))
		req.Header.Set("Authorization", "Bearer "+accessToken)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}

	t.Run("persists a limit set on create", func(t *testing.T) {
		w := send(t, http.MethodPost, "/api/v1/games/", CreateGameRequest{
			CommunityID:                 int32(fixtures.TestCommunity.ID),
			Title:                       "Capped Game",
			Description:                 "Testing max_conversation_participants=4",
			MaxConversationParticipants: limit(4),
		})
		core.AssertEqual(t, http.StatusCreated, w.Code, "Should return 201: "+w.Body.String())
		var response GameResponse
		json.NewDecoder(w.Body).Decode(&response)
		if response.MaxConversationParticipants == nil || *response.MaxConversationParticipants != 4 {
			t.Fatalf("response max_conversation_participants = %v, want 4", response.MaxConversationParticipants)
		}

		game, err := gameService.GetGame(context.Background(), response.ID)
		core.AssertNoError(t, err, "Should retrieve game")
		core.AssertEqual(t, true, game.MaxConversationParticipants.Valid, "limit should be stored")
		core.AssertEqual(t, int16(4), game.MaxConversationParticipants.Int16, "limit should be 4 in DB")
	})

	t.Run("absent on create means no limit", func(t *testing.T) {
		w := send(t, http.MethodPost, "/api/v1/games/", CreateGameRequest{
			CommunityID: int32(fixtures.TestCommunity.ID),
			Title:       "Uncapped Game",
			Description: "Testing max_conversation_participants absent",
		})
		core.AssertEqual(t, http.StatusCreated, w.Code, "Should return 201: "+w.Body.String())
		var raw map[string]any
		json.NewDecoder(w.Body).Decode(&raw)
		if _, present := raw["max_conversation_participants"]; present {
			t.Fatalf("response carries max_conversation_participants=%v, want the key absent", raw["max_conversation_participants"])
		}

		game, err := gameService.GetGame(context.Background(), int32(raw["id"].(float64)))
		core.AssertNoError(t, err, "Should retrieve game")
		core.AssertEqual(t, false, game.MaxConversationParticipants.Valid, "limit should be NULL in DB")
	})

	for _, tc := range []struct {
		name  string
		limit int16
	}{{"below minimum", 1}, {"above maximum", 11}} {
		t.Run("rejects a limit "+tc.name, func(t *testing.T) {
			w := send(t, http.MethodPost, "/api/v1/games/", CreateGameRequest{
				CommunityID:                 int32(fixtures.TestCommunity.ID),
				Title:                       "Out Of Range Game",
				Description:                 "Testing an out-of-range limit",
				MaxConversationParticipants: limit(tc.limit),
			})
			core.AssertEqual(t, http.StatusUnprocessableEntity, w.Code, "Should return 422: "+w.Body.String())
		})
	}

	t.Run("can be changed and cleared via update", func(t *testing.T) {
		game, err := gameService.CreateGame(context.Background(), core.CreateGameRequest{
			Title:                       "Update Limit Game",
			Description:                 "Testing update",
			GMUserID:                    int32(fixtures.TestUser.ID),
			CommunityID:                 int32(fixtures.TestCommunity.ID),
			MaxConversationParticipants: limit(2),
		})
		core.AssertNoError(t, err, "Game creation should succeed")
		path := "/api/v1/games/" + strconv.Itoa(int(game.ID))

		w := send(t, http.MethodPut, path, UpdateGameRequest{
			Title:                       game.Title,
			Description:                 game.Description,
			MaxConversationParticipants: limit(10),
		})
		core.AssertEqual(t, http.StatusOK, w.Code, "Should return 200: "+w.Body.String())
		updated, err := gameService.GetGame(context.Background(), game.ID)
		core.AssertNoError(t, err, "Should retrieve updated game")
		core.AssertEqual(t, int16(10), updated.MaxConversationParticipants.Int16, "limit should be 10 after update")

		// Update is a full replace: omitting the key removes the limit.
		w = send(t, http.MethodPut, path, UpdateGameRequest{
			Title:       game.Title,
			Description: game.Description,
		})
		core.AssertEqual(t, http.StatusOK, w.Code, "Should return 200: "+w.Body.String())
		updated, err = gameService.GetGame(context.Background(), game.ID)
		core.AssertNoError(t, err, "Should retrieve updated game")
		core.AssertEqual(t, false, updated.MaxConversationParticipants.Valid, "limit should be cleared after update omits it")
	})
}

// TestCreateGame_WithSettings tests game creation with is_anonymous and auto_accept_audience settings
// This test verifies the fix for Issues 2.1 and 2.2 - settings persistence
func TestCreateGame_WithSettings(t *testing.T) {
	testDB := core.NewTestDatabase(t)
	defer testDB.Close()

	testDB.CleanupTables(t, "games", "sessions", "users")
	defer testDB.CleanupTables(t, "games", "sessions", "users")

	app := core.NewTestApp(testDB.Pool)
	router := setupGameTestRouter(app, testDB)
	fixtures := testDB.SetupFixtures(t)

	// Create auth token for test user
	accessToken, err := core.CreateTestJWTTokenForUser(app, fixtures.TestUser)
	core.AssertNoError(t, err, "Test token creation should succeed")

	tests := []struct {
		name                       string
		isAnonymous                bool
		autoAcceptAudience         bool
		expectedIsAnonymous        bool
		expectedAutoAcceptAudience bool
		description                string
	}{
		{
			name:                       "Both settings false",
			isAnonymous:                false,
			autoAcceptAudience:         false,
			expectedIsAnonymous:        false,
			expectedAutoAcceptAudience: false,
			description:                "Default settings - both false",
		},
		{
			name:                       "Anonymous mode enabled",
			isAnonymous:                true,
			autoAcceptAudience:         false,
			expectedIsAnonymous:        true,
			expectedAutoAcceptAudience: false,
			description:                "Only anonymous mode enabled",
		},
		{
			name:                       "Auto accept audience enabled",
			isAnonymous:                false,
			autoAcceptAudience:         true,
			expectedIsAnonymous:        false,
			expectedAutoAcceptAudience: true,
			description:                "Only auto accept audience enabled",
		},
		{
			name:                       "Both settings enabled",
			isAnonymous:                true,
			autoAcceptAudience:         true,
			expectedIsAnonymous:        true,
			expectedAutoAcceptAudience: true,
			description:                "Both anonymous mode and auto accept audience enabled",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// Create request payload
			requestBody := CreateGameRequest{
				CommunityID:        int32(fixtures.TestCommunity.ID),
				Title:              "Test Game - " + tt.name,
				Description:        "Testing game creation with settings",
				IsAnonymous:        tt.isAnonymous,
				AutoAcceptAudience: tt.autoAcceptAudience,
			}

			bodyBytes, err := json.Marshal(requestBody)
			core.AssertNoError(t, err, "Request marshaling should succeed")

			// Make POST request to create game
			req := httptest.NewRequest(http.MethodPost, "/api/v1/games/", bytes.NewBuffer(bodyBytes))
			req.Header.Set("Authorization", "Bearer "+accessToken)
			req.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)

			// Assert response
			core.AssertEqual(t, http.StatusCreated, w.Code, "Should return 201 Created")

			var response GameResponse
			err = json.NewDecoder(w.Body).Decode(&response)
			core.AssertNoError(t, err, "Should decode response")

			// Verify settings were persisted
			core.AssertEqual(t, tt.expectedIsAnonymous, response.IsAnonymous, tt.description+" - is_anonymous should match")

			// Verify in database directly
			gameService := &db.GameService{DB: testDB.Pool, Logger: app.ObsLogger}
			game, err := gameService.GetGame(context.Background(), response.ID)
			core.AssertNoError(t, err, "Should retrieve game from database")

			core.AssertEqual(t, tt.expectedIsAnonymous, game.IsAnonymous, tt.description+" - DB is_anonymous should match")
			core.AssertEqual(t, tt.expectedAutoAcceptAudience, game.AutoAcceptAudience, tt.description+" - DB auto_accept_audience should match")
		})
	}
}

// TestUpdateGame_WithSettings tests game update with is_anonymous and auto_accept_audience settings
// This test verifies the fix for Issue 2.2 - settings persistence on update
func TestUpdateGame_WithSettings(t *testing.T) {
	testDB := core.NewTestDatabase(t)
	defer testDB.Close()

	testDB.CleanupTables(t, "games", "sessions", "users")
	defer testDB.CleanupTables(t, "games", "sessions", "users")

	app := core.NewTestApp(testDB.Pool)
	router := setupGameTestRouter(app, testDB)
	fixtures := testDB.SetupFixtures(t)

	// Create auth token for test user (GM)
	accessToken, err := core.CreateTestJWTTokenForUser(app, fixtures.TestUser)
	core.AssertNoError(t, err, "Test token creation should succeed")

	// Create a game with settings initially false
	gameService := &db.GameService{DB: testDB.Pool, Logger: app.ObsLogger}
	game, err := gameService.CreateGame(context.Background(), core.CreateGameRequest{
		Title:              "Test Game for Update",
		Description:        "Testing game update with settings",
		GMUserID:           int32(fixtures.TestUser.ID),
		CommunityID:        int32(fixtures.TestCommunity.ID),
		IsAnonymous:        false,
		AutoAcceptAudience: false,
	})
	core.AssertNoError(t, err, "Game creation should succeed")

	tests := []struct {
		name                       string
		isAnonymous                bool
		autoAcceptAudience         bool
		expectedIsAnonymous        bool
		expectedAutoAcceptAudience bool
		description                string
	}{
		{
			name:                       "Enable both settings",
			isAnonymous:                true,
			autoAcceptAudience:         true,
			expectedIsAnonymous:        true,
			expectedAutoAcceptAudience: true,
			description:                "Update to enable both settings",
		},
		{
			name:                       "Enable only anonymous mode",
			isAnonymous:                true,
			autoAcceptAudience:         false,
			expectedIsAnonymous:        true,
			expectedAutoAcceptAudience: false,
			description:                "Update to enable only anonymous mode",
		},
		{
			name:                       "Enable only auto accept audience",
			isAnonymous:                false,
			autoAcceptAudience:         true,
			expectedIsAnonymous:        false,
			expectedAutoAcceptAudience: true,
			description:                "Update to enable only auto accept audience",
		},
		{
			name:                       "Disable both settings",
			isAnonymous:                false,
			autoAcceptAudience:         false,
			expectedIsAnonymous:        false,
			expectedAutoAcceptAudience: false,
			description:                "Update to disable both settings",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// Create update request payload
			requestBody := UpdateGameRequest{
				Title:              game.Title,
				Description:        game.Description,
				IsAnonymous:        tt.isAnonymous,
				AutoAcceptAudience: tt.autoAcceptAudience,
			}

			bodyBytes, err := json.Marshal(requestBody)
			core.AssertNoError(t, err, "Request marshaling should succeed")

			// Make PUT request to update game
			req := httptest.NewRequest(http.MethodPut, "/api/v1/games/"+strconv.Itoa(int(game.ID)), bytes.NewBuffer(bodyBytes))
			req.Header.Set("Authorization", "Bearer "+accessToken)
			req.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)

			// Assert response
			core.AssertEqual(t, http.StatusOK, w.Code, "Should return 200 OK")

			var response GameResponse
			err = json.NewDecoder(w.Body).Decode(&response)
			core.AssertNoError(t, err, "Should decode response")

			// Verify settings were updated
			core.AssertEqual(t, tt.expectedIsAnonymous, response.IsAnonymous, tt.description+" - is_anonymous should match")

			// Verify in database directly
			updatedGame, err := gameService.GetGame(context.Background(), game.ID)
			core.AssertNoError(t, err, "Should retrieve updated game from database")

			core.AssertEqual(t, tt.expectedIsAnonymous, updatedGame.IsAnonymous, tt.description+" - DB is_anonymous should match")
			core.AssertEqual(t, tt.expectedAutoAcceptAudience, updatedGame.AutoAcceptAudience, tt.description+" - DB auto_accept_audience should match")
		})
	}
}

// TestCreateGame_SettingsPersistAfterRefresh tests that settings persist across page refreshes
// This is an additional verification test to ensure database persistence
func TestCreateGame_SettingsPersistAfterRefresh(t *testing.T) {
	testDB := core.NewTestDatabase(t)
	defer testDB.Close()

	testDB.CleanupTables(t, "games", "sessions", "users")
	defer testDB.CleanupTables(t, "games", "sessions", "users")

	app := core.NewTestApp(testDB.Pool)
	fixtures := testDB.SetupFixtures(t)
	gameService := &db.GameService{DB: testDB.Pool, Logger: app.ObsLogger}

	// Create game with both settings enabled
	game, err := gameService.CreateGame(context.Background(), core.CreateGameRequest{
		Title:              "Test Persistence Game",
		Description:        "Testing settings persistence",
		GMUserID:           int32(fixtures.TestUser.ID),
		CommunityID:        int32(fixtures.TestCommunity.ID),
		IsAnonymous:        true,
		AutoAcceptAudience: true,
	})
	core.AssertNoError(t, err, "Game creation should succeed")

	// Simulate "page refresh" by fetching the game again
	retrievedGame, err := gameService.GetGame(context.Background(), game.ID)
	core.AssertNoError(t, err, "Should retrieve game from database")

	// Verify settings persisted
	core.AssertEqual(t, true, retrievedGame.IsAnonymous, "is_anonymous should persist")
	core.AssertEqual(t, true, retrievedGame.AutoAcceptAudience, "auto_accept_audience should persist")

	// Update with settings disabled
	_, err = gameService.UpdateGame(context.Background(), core.UpdateGameRequest{
		ID:                 game.ID,
		Title:              game.Title,
		Description:        game.Description,
		IsAnonymous:        false,
		AutoAcceptAudience: false,
	})
	core.AssertNoError(t, err, "Game update should succeed")

	// Retrieve again after update
	updatedGame, err := gameService.GetGame(context.Background(), game.ID)
	core.AssertNoError(t, err, "Should retrieve updated game from database")

	// Verify settings were updated and persist
	core.AssertEqual(t, false, updatedGame.IsAnonymous, "is_anonymous should update and persist")
	core.AssertEqual(t, false, updatedGame.AutoAcceptAudience, "auto_accept_audience should update and persist")
}

// TestCreateGame_CommonRoomSchedule verifies that schedule fields can be set at creation time.
func TestCreateGame_CommonRoomSchedule(t *testing.T) {
	testDB := core.NewTestDatabase(t)
	defer testDB.Close()

	testDB.CleanupTables(t, "games", "sessions", "users")
	defer testDB.CleanupTables(t, "games", "sessions", "users")

	app := core.NewTestApp(testDB.Pool)
	router := setupGameTestRouter(app, testDB)
	fixtures := testDB.SetupFixtures(t)

	accessToken, err := core.CreateTestJWTTokenForUser(app, fixtures.TestUser)
	core.AssertNoError(t, err, "Test token creation should succeed")

	gameService := &db.GameService{DB: testDB.Pool, Logger: app.ObsLogger}

	openDay := int16(6)  // Saturday
	closeDay := int16(0) // Sunday
	openTime := "10:00"
	closeTime := "22:00"
	tz := "America/Chicago"

	t.Run("saves schedule fields on create", func(t *testing.T) {
		body := CreateGameRequest{
			CommunityID:         int32(fixtures.TestCommunity.ID),
			Title:               "Schedule Create Test",
			Description:         "Testing schedule fields at creation",
			CommonRoomOpenDay:   &openDay,
			CommonRoomOpenTime:  &openTime,
			CommonRoomCloseDay:  &closeDay,
			CommonRoomCloseTime: &closeTime,
			ScheduleTimezone:    &tz,
		}
		bodyBytes, _ := json.Marshal(body)
		req := httptest.NewRequest(http.MethodPost, "/api/v1/games/", bytes.NewBuffer(bodyBytes))
		req.Header.Set("Authorization", "Bearer "+accessToken)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)

		core.AssertEqual(t, http.StatusCreated, w.Code, "Should return 201")

		var response GameResponse
		json.NewDecoder(w.Body).Decode(&response)
		core.AssertEqual(t, int16(6), *response.CommonRoomOpenDay, "open day should be Saturday (6)")
		core.AssertEqual(t, "10:00", *response.CommonRoomOpenTime, "open time should be 10:00")
		core.AssertEqual(t, int16(0), *response.CommonRoomCloseDay, "close day should be Sunday (0)")
		core.AssertEqual(t, "22:00", *response.CommonRoomCloseTime, "close time should be 22:00")
		core.AssertEqual(t, "America/Chicago", *response.ScheduleTimezone, "timezone should persist")

		saved, err := gameService.GetGame(context.Background(), response.ID)
		core.AssertNoError(t, err, "Should retrieve saved game")
		core.AssertEqual(t, true, saved.CommonRoomOpenDay.Valid, "open day should be set in DB")
		core.AssertEqual(t, int16(6), saved.CommonRoomOpenDay.Int16, "open day value in DB")
		core.AssertEqual(t, "America/Chicago", saved.ScheduleTimezone.String, "timezone in DB")
	})

	t.Run("rejects partial schedule fields on create", func(t *testing.T) {
		body := CreateGameRequest{
			CommunityID:        int32(fixtures.TestCommunity.ID),
			Title:              "Partial Schedule Create Test",
			Description:        "Testing partial schedule rejection on create",
			CommonRoomOpenDay:  &openDay,
			CommonRoomOpenTime: &openTime,
			// Missing close fields and timezone
		}
		bodyBytes, _ := json.Marshal(body)
		req := httptest.NewRequest(http.MethodPost, "/api/v1/games/", bytes.NewBuffer(bodyBytes))
		req.Header.Set("Authorization", "Bearer "+accessToken)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)

		core.AssertEqual(t, http.StatusUnprocessableEntity, w.Code, "Should return 422 for partial schedule fields on create")
	})
}

// TestUpdateGame_CommonRoomSchedule_PartialFill verifies that submitting only some schedule fields is rejected.
func TestUpdateGame_CommonRoomSchedule_PartialFill(t *testing.T) {
	testDB := core.NewTestDatabase(t)
	defer testDB.Close()

	testDB.CleanupTables(t, "games", "sessions", "users")
	defer testDB.CleanupTables(t, "games", "sessions", "users")

	app := core.NewTestApp(testDB.Pool)
	router := setupGameTestRouter(app, testDB)
	fixtures := testDB.SetupFixtures(t)

	accessToken, err := core.CreateTestJWTTokenForUser(app, fixtures.TestUser)
	core.AssertNoError(t, err, "Test token creation should succeed")

	gameService := &db.GameService{DB: testDB.Pool, Logger: app.ObsLogger}
	game, err := gameService.CreateGame(context.Background(), core.CreateGameRequest{
		Title:       "Partial Schedule Test Game",
		Description: "Testing partial schedule rejection",
		GMUserID:    int32(fixtures.TestUser.ID),
		CommunityID: int32(fixtures.TestCommunity.ID),
	})
	core.AssertNoError(t, err, "Should create game")

	openDay := int16(1)
	closeDay := int16(2)
	openTime := "09:00"
	closeTime := "17:00"

	t.Run("rejects when only open fields present", func(t *testing.T) {
		updateBody := UpdateGameRequest{
			Title:              game.Title,
			Description:        game.Description,
			CommonRoomOpenDay:  &openDay,
			CommonRoomOpenTime: &openTime,
		}
		bodyBytes, _ := json.Marshal(updateBody)
		req := httptest.NewRequest(http.MethodPut, "/api/v1/games/"+strconv.Itoa(int(game.ID)), bytes.NewBuffer(bodyBytes))
		req.Header.Set("Authorization", "Bearer "+accessToken)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		core.AssertEqual(t, http.StatusUnprocessableEntity, w.Code, "Should return 422 for partial schedule fields")
	})

	t.Run("rejects when all day/time fields present but timezone missing", func(t *testing.T) {
		updateBody := UpdateGameRequest{
			Title:               game.Title,
			Description:         game.Description,
			CommonRoomOpenDay:   &openDay,
			CommonRoomOpenTime:  &openTime,
			CommonRoomCloseDay:  &closeDay,
			CommonRoomCloseTime: &closeTime,
			// Intentionally omit ScheduleTimezone
		}
		bodyBytes, _ := json.Marshal(updateBody)
		req := httptest.NewRequest(http.MethodPut, "/api/v1/games/"+strconv.Itoa(int(game.ID)), bytes.NewBuffer(bodyBytes))
		req.Header.Set("Authorization", "Bearer "+accessToken)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		core.AssertEqual(t, http.StatusUnprocessableEntity, w.Code, "Should return 422 when timezone is missing")
	})
}

// TestUpdateGame_CommonRoomSchedule verifies that schedule fields persist and can be cleared.
func TestUpdateGame_CommonRoomSchedule(t *testing.T) {
	testDB := core.NewTestDatabase(t)
	defer testDB.Close()

	testDB.CleanupTables(t, "games", "sessions", "users")
	defer testDB.CleanupTables(t, "games", "sessions", "users")

	app := core.NewTestApp(testDB.Pool)
	router := setupGameTestRouter(app, testDB)
	fixtures := testDB.SetupFixtures(t)

	accessToken, err := core.CreateTestJWTTokenForUser(app, fixtures.TestUser)
	core.AssertNoError(t, err, "Test token creation should succeed")

	gameService := &db.GameService{DB: testDB.Pool, Logger: app.ObsLogger}
	game, err := gameService.CreateGame(context.Background(), core.CreateGameRequest{
		Title:       "Schedule Test Game",
		Description: "Testing common room schedule persistence",
		GMUserID:    int32(fixtures.TestUser.ID),
		CommunityID: int32(fixtures.TestCommunity.ID),
	})
	core.AssertNoError(t, err, "Should create game")

	openDay := int16(6)  // Saturday
	closeDay := int16(0) // Sunday
	openTime := "10:00"
	closeTime := "22:00"
	tz := "America/New_York"

	t.Run("saves schedule fields", func(t *testing.T) {
		updateBody := UpdateGameRequest{
			Title:               game.Title,
			Description:         game.Description,
			CommonRoomOpenDay:   &openDay,
			CommonRoomOpenTime:  &openTime,
			CommonRoomCloseDay:  &closeDay,
			CommonRoomCloseTime: &closeTime,
			ScheduleTimezone:    &tz,
		}
		bodyBytes, _ := json.Marshal(updateBody)
		req := httptest.NewRequest(http.MethodPut, "/api/v1/games/"+strconv.Itoa(int(game.ID)), bytes.NewBuffer(bodyBytes))
		req.Header.Set("Authorization", "Bearer "+accessToken)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)

		core.AssertEqual(t, http.StatusOK, w.Code, "Should return 200")

		var response GameResponse
		json.NewDecoder(w.Body).Decode(&response)
		core.AssertEqual(t, int16(6), *response.CommonRoomOpenDay, "open day should be Saturday (6)")
		core.AssertEqual(t, "10:00", *response.CommonRoomOpenTime, "open time should be 10:00")
		core.AssertEqual(t, int16(0), *response.CommonRoomCloseDay, "close day should be Sunday (0)")
		core.AssertEqual(t, "22:00", *response.CommonRoomCloseTime, "close time should be 22:00")
		core.AssertEqual(t, "America/New_York", *response.ScheduleTimezone, "timezone should persist")

		saved, err := gameService.GetGame(context.Background(), game.ID)
		core.AssertNoError(t, err, "Should retrieve saved game")
		core.AssertEqual(t, true, saved.CommonRoomOpenDay.Valid, "open day should be set in DB")
		core.AssertEqual(t, int16(6), saved.CommonRoomOpenDay.Int16, "open day value in DB")
		core.AssertEqual(t, "America/New_York", saved.ScheduleTimezone.String, "timezone in DB")
	})

	t.Run("clears schedule when fields omitted", func(t *testing.T) {
		updateBody := UpdateGameRequest{
			Title:       game.Title,
			Description: game.Description,
		}
		bodyBytes, _ := json.Marshal(updateBody)
		req := httptest.NewRequest(http.MethodPut, "/api/v1/games/"+strconv.Itoa(int(game.ID)), bytes.NewBuffer(bodyBytes))
		req.Header.Set("Authorization", "Bearer "+accessToken)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)

		core.AssertEqual(t, http.StatusOK, w.Code, "Should return 200")

		var response GameResponse
		json.NewDecoder(w.Body).Decode(&response)
		if response.CommonRoomOpenDay != nil {
			t.Errorf("CommonRoomOpenDay should be nil after clearing, got %v", *response.CommonRoomOpenDay)
		}
		if response.ScheduleTimezone != nil {
			t.Errorf("ScheduleTimezone should be nil after clearing, got %v", *response.ScheduleTimezone)
		}
	})
}

// share_gm_board is set by its own endpoint (pkg/gmboard). The game read
// reports it so a viewer's client knows when to offer the results board, and
// saving the game's other settings must leave it alone.
func TestGame_ReportsResultsBoardSharing(t *testing.T) {
	testDB := core.NewTestDatabase(t)
	defer testDB.Close()

	app := core.NewTestApp(testDB.Pool)
	router := setupGameTestRouter(app, testDB)
	fixtures := testDB.SetupFixtures(t)
	accessToken, err := core.CreateTestJWTTokenForUser(app, fixtures.TestUser)
	core.AssertNoError(t, err, "Test token creation should succeed")

	gameService := &db.GameService{DB: testDB.Pool, Logger: app.ObsLogger}
	game, err := gameService.CreateGame(context.Background(), core.CreateGameRequest{
		Title: "Shared Board Game", Description: "Testing share_gm_board",
		GMUserID: int32(fixtures.TestUser.ID), CommunityID: int32(fixtures.TestCommunity.ID),
	})
	core.AssertNoError(t, err, "Game creation should succeed")
	_, err = testDB.Pool.Exec(context.Background(), "UPDATE games SET share_gm_board = true WHERE id = $1", game.ID)
	core.AssertNoError(t, err, "Setting share_gm_board should succeed")

	call := func(method string, body any) map[string]any {
		t.Helper()
		var buf bytes.Buffer
		if body != nil {
			_ = json.NewEncoder(&buf).Encode(body)
		}
		req := httptest.NewRequest(method, "/api/v1/games/"+strconv.Itoa(int(game.ID)), &buf)
		req.Header.Set("Authorization", "Bearer "+accessToken)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		core.AssertEqual(t, http.StatusOK, w.Code, method+" should return 200: "+w.Body.String())
		var out map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return out
	}

	core.AssertEqual(t, true, call(http.MethodGet, nil)["share_gm_board"], "the read reports sharing")
	updated := call(http.MethodPut, UpdateGameRequest{Title: "Renamed", Description: game.Description})
	core.AssertEqual(t, true, updated["share_gm_board"], "the update answers with the stored value")
	core.AssertEqual(t, true, call(http.MethodGet, nil)["share_gm_board"], "an update leaves sharing alone")
}
