package main

/*
#cgo LDFLAGS: -framework Security
#include <Security/Security.h>
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
static OSStatus disableKeychainUI(void) { return SecKeychainSetUserInteractionAllowed(false); }
#pragma clang diagnostic pop
*/
import "C"

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"

	keychain "github.com/keybase/go-keychain"
	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/auth"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
	"github.com/sandertv/gophertunnel/minecraft/realms"
	"golang.org/x/oauth2"
)

const serviceName = "PicklesBot Bedrock Realm"
const account = "play-account"

// Only the explicit setup command may display device sign-in or Keychain UI.
func setupRealmLogin(ctx context.Context) error {
	data, err := keychain.GetGenericPassword(serviceName, account, "", "")
	if err != nil {
		return err
	}
	if len(data) > 0 {
		return nil
	}
	token, err := auth.RequestLiveTokenContext(ctx, os.Stdout)
	if err != nil {
		return errors.New("Xbox device sign-in failed")
	}
	data, err = json.Marshal(token)
	if err != nil {
		return err
	}
	item := keychain.NewGenericPassword(serviceName, account, serviceName, data, "")
	item.SetSynchronizable(keychain.SynchronizableNo)
	item.SetAccessible(keychain.AccessibleWhenUnlockedThisDeviceOnly)
	return keychain.AddItem(item)
}

func connectRealm(ctx context.Context, id int) (*minecraft.Conn, string, func(), error) {
	if C.disableKeychainUI() != 0 {
		return nil, "", nil, errors.New("could not disable Keychain prompts for unattended run")
	}
	raw, err := keychain.GetGenericPassword(serviceName, account, "", "")
	if err != nil || len(raw) == 0 {
		return nil, "", nil, errors.New("PicklesBot sign-in is unavailable for unattended Keychain access")
	}
	var token oauth2.Token
	if json.Unmarshal(raw, &token) != nil {
		return nil, "", nil, errors.New("invalid saved PicklesBot sign-in")
	}
	src := auth.AndroidConfig.TokenSource(ctx, &token)
	route, err := realms.NewClient(src, nil).RealmAddress(ctx, id)
	if err != nil {
		return nil, "", nil, fmt.Errorf("could not resolve test Realm %d with the saved account", id)
	}
	d := minecraft.Dialer{TokenSource: src, PacketFunc: func(h packet.Header, payload []byte, _, _ net.Addr) {
		if h.PacketID == packet.IDDisconnect {
			var reason int32
			if protocol.Varint32(bytes.NewReader(payload), &reason) == nil {
				fmt.Fprintln(os.Stderr, "Realm disconnect reason:", reason)
			}
		}
	}}
	name := string(route.NetworkProtocol)
	var conn *minecraft.Conn
	stop := func() {}
	switch realms.ParseNetworkProtocol(name) {
	case realms.NetworkProtocolNetherNetJSONRPC:
		conn, stop, err = dialHosted(ctx, d, route)
	case realms.NetworkProtocolDefault:
		conn, err = d.DialContext(ctx, "raknet", route.Address)
	default:
		return nil, "", nil, fmt.Errorf("unsupported Realm transport %q", name)
	}
	if err != nil {
		return nil, "", nil, fmt.Errorf("test Realm %d failed to connect over %s", id, name)
	}
	return conn, name, stop, nil
}
