//go:build !darwin

package main

import (
	"context"
	"errors"
	"github.com/sandertv/gophertunnel/minecraft"
)

func connectRealm(context.Context, int) (*minecraft.Conn, string, func(), error) {
	return nil, "", nil, errors.New("authenticated test Realm joins use the signed macOS client")
}

func setupRealmLogin(context.Context) error {
	return errors.New("Realm sign-in requires the signed macOS client")
}
