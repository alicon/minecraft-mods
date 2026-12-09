package main

import (
	"context"
	"crypto/ecdsa"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/df-mc/go-nethernet"
	"github.com/df-mc/go-playfab/v2"
	"github.com/df-mc/go-xsapi/v2"
	"github.com/google/uuid"
	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/auth"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/realms"
	"github.com/sandertv/gophertunnel/minecraft/service"
	"golang.org/x/oauth2"
)

type rpcSignal struct {
	ctx       context.Context
	cancel    context.CancelCauseFunc
	ws        *websocket.Conn
	id        string
	turn      *nethernet.Credentials
	mu        sync.Mutex
	observers map[nethernet.Notifier]bool
}
type rpcMessage struct {
	ID     json.RawMessage
	Method string
	Result json.RawMessage
	Params json.RawMessage
	Error  json.RawMessage
}

func (s *rpcSignal) Context() context.Context                                    { return s.ctx }
func (s *rpcSignal) NetworkID() string                                           { return s.id }
func (s *rpcSignal) PongData([]byte)                                             {}
func (s *rpcSignal) Credentials(context.Context) (*nethernet.Credentials, error) { return s.turn, nil }
func (s *rpcSignal) Notify(n nethernet.Notifier) func() {
	s.mu.Lock()
	s.observers[n] = true
	s.mu.Unlock()
	return func() {
		s.mu.Lock()
		delete(s.observers, n)
		s.mu.Unlock()
	}
}
func (s *rpcSignal) request(ctx context.Context, method string, params any) error {
	return wsjson.Write(ctx, s.ws, map[string]any{"jsonrpc": "2.0", "method": method, "params": params, "id": uuid.NewString()})
}
func (s *rpcSignal) Signal(ctx context.Context, signal *nethernet.Signal) error {
	inner, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "method": "Signaling_WebRtc_v1_0", "params": map[string]any{"netherNetId": s.id, "message": signal.String()}})
	if err != nil {
		return err
	}
	return s.request(ctx, "Signaling_SendClientMessage_v1_0", map[string]any{"toPlayerId": signal.NetworkID, "messageId": uuid.NewString(), "message": string(inner)})
}
func (s *rpcSignal) receive(raw json.RawMessage) {
	type delivery struct {
		From    string
		Message string
	}
	var batch []delivery
	if err := json.Unmarshal(raw, &batch); err != nil {
		var one delivery
		if json.Unmarshal(raw, &one) != nil {
			return
		}
		batch = []delivery{one}
	}
	for _, m := range batch {
		var envelope struct {
			Params struct {
				Message string
			}
		}
		payload := m.Message
		if json.Unmarshal([]byte(payload), &envelope) == nil && envelope.Params.Message != "" {
			payload = envelope.Params.Message
		}
		sig := nethernet.Signal{NetworkID: m.From}
		if sig.UnmarshalText([]byte(payload)) != nil {
			continue
		}
		s.mu.Lock()
		for n := range s.observers {
			n.NotifySignal(&sig)
		}
		s.mu.Unlock()
	}
}
func (s *rpcSignal) read() {
	for {
		var m rpcMessage
		if err := wsjson.Read(s.ctx, s.ws, &m); err != nil {
			s.cancel(err)
			return
		}
		if len(m.Error) > 0 && string(m.Error) != "null" {
			var failure struct {
				Code    int
				Message string
			}
			_ = json.Unmarshal(m.Error, &failure)
			s.cancel(fmt.Errorf("signaling RPC error %d: %.200s", failure.Code, failure.Message))
			return
		}
		if m.Method == "Signaling_ReceiveMessage_v1_0" {
			s.receive(m.Params)
		}
		if m.Method != "" && len(m.ID) > 0 {
			if err := wsjson.Write(s.ctx, s.ws, map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": nil}); err != nil {
				s.cancel(err)
				return
			}
		}
	}
}
func (s *rpcSignal) ping() {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-ticker.C:
			if err := s.request(s.ctx, "System_Ping_v1_0", []any{}); err != nil {
				s.cancel(err)
				return
			}
		}
	}
}

type realmLogin struct {
	oauth2.TokenSource
	services service.TokenSource
	env      *service.AuthorizationEnvironment
}

func (r realmLogin) MultiplayerToken(ctx context.Context, key *ecdsa.PublicKey) (string, error) {
	return r.env.MultiplayerToken(ctx, r.services, key)
}

func dialHosted(ctx context.Context, d minecraft.Dialer, route realms.RealmAddress) (*minecraft.Conn, func(), error) {
	noop := func() {}
	discovery, err := service.Discover(ctx, service.ApplicationTypeMinecraftPE, protocol.CurrentVersion)
	if err != nil {
		return nil, noop, err
	}
	var env service.AuthorizationEnvironment
	if err = discovery.Environment(&env); err != nil {
		return nil, noop, err
	}
	xbox, err := (xsapi.ClientConfig{RTAMode: xsapi.RTADisabled}).New(ctx, auth.ContextSession(ctx, d.TokenSource))
	if err != nil {
		return nil, noop, err
	}
	defer xbox.Close()
	pf, err := playfab.LoginWithXbox(ctx, env.PlayFabTitleID, xbox, playfab.ClientConfig{CreateAccount: true})
	if err != nil {
		return nil, noop, err
	}
	defer pf.Close()
	services := env.TokenSource(pf, service.TokenConfig{})
	token, err := services.ServiceToken(ctx)
	if err != nil {
		return nil, noop, err
	}
	host := "signal.franchise.minecraft-services.net"
	region := strings.ToLower(route.SessionRegionData.RegionName)
	if regexp.MustCompile("^[a-z0-9-]+$").MatchString(region) {
		candidate := "signal-" + region + ".franchise.minecraft-services.net"
		if _, err := net.DefaultResolver.LookupHost(ctx, candidate); err == nil {
			host = candidate
		}
	}
	headers := http.Header{}
	headers.Set("Authorization", token.AuthorizationHeader)
	headers.Set("Session-Id", uuid.NewString())
	headers.Set("Request-Id", uuid.NewString())
	ws, _, err := websocket.Dial(ctx, "wss://"+host+"/ws/v1.0/messaging/connect", &websocket.DialOptions{HTTPHeader: headers})
	if err != nil {
		return nil, noop, err
	}
	ws.SetReadLimit(2 << 20)
	sc, cancel := context.WithCancelCause(ctx)
	s := &rpcSignal{ctx: sc, cancel: cancel, ws: ws, id: token.Claims.PlayerMessagingID.String(), observers: map[nethernet.Notifier]bool{}}
	closeSignal := func() {
		cancel(context.Canceled)
		ws.CloseNow()
	}
	c, stop := context.WithTimeout(ctx, 20*time.Second)
	defer stop()
	id := uuid.NewString()
	err = wsjson.Write(c, ws, map[string]any{"id": id, "jsonrpc": "2.0", "method": "Signaling_TurnAuth_v1_0", "params": map[string]any{}})
	for err == nil && s.turn == nil {
		var m rpcMessage
		if err = wsjson.Read(c, ws, &m); err != nil {
			break
		}
		if string(m.ID) == fmt.Sprintf("%q", id) {
			var creds nethernet.Credentials
			if err = json.Unmarshal(m.Result, &creds); err == nil && len(creds.ICEServers) > 0 {
				s.turn = &creds
			} else {
				err = fmt.Errorf("signaling service did not return TURN credentials")
			}
		}
	}
	if err != nil {
		closeSignal()
		return nil, noop, err
	}
	go s.read()
	go s.ping()
	master, err := pf.MasterPlayerAccount().EntityToken(ctx)
	if err != nil {
		closeSignal()
		return nil, noop, err
	}
	d.ClientData.PlayFabID = strings.ToLower(master.Entity.ID)
	d.TokenSource = realmLogin{d.TokenSource, services, &env}
	d.XBLClient = xbox
	d.PlayFabClient = pf
	conn, err := d.DialContextNetwork(sc, minecraft.NetherNet{Signaling: s, Dialer: nethernet.Dialer{DisableTrickleICE: true}}, route.Address)
	if err != nil {
		cause := context.Cause(sc)
		closeSignal()
		if cause != nil {
			return nil, noop, fmt.Errorf("Realm signaling: %w", cause)
		}
		return nil, noop, err
	}
	return conn, closeSignal, nil
}
