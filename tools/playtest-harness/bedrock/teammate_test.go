package main

import "testing"

func TestTeammateOnlyMovesOnAnOwnerRequestForThisVisit(t *testing.T) {
	var policy teammatePolicy
	if reply := policy.command(teammateOwner, followRequest, 1); reply != "" {
		t.Fatalf("absent owner's message received a reply: %q", reply)
	}
	policy.ownerPresent = true
	if reply := policy.command(teammateBystander, followRequest, 2); reply != "" {
		t.Fatalf("bystander's request received a reply: %q", reply)
	}
	if follow, _ := policy.step(3); follow {
		t.Fatal("helper followed the bystander")
	}
	if reply := policy.command(teammateOwner, "  PICKLES, FOLLOW ME  ", 5); reply != followReply {
		t.Fatalf("owner's message received %q", reply)
	}
	if follow, _ := policy.step(6); !follow {
		t.Fatal("helper did not follow its owner")
	}
	policy.command(teammateBystander, stopRequest, 7)
	if follow, _ := policy.step(7); !follow {
		t.Fatal("bystander stopped the owner’s task")
	}
	if reply := policy.command(teammateOwner, "pickles stop", 8); reply != stopReply {
		t.Fatalf("owner's stop received %q", reply)
	}
	if follow, _ := policy.step(8); follow {
		t.Fatal("helper moved after stop")
	}
	policy.command(teammateOwner, followRequest, 9)
	policy.leave()
	if follow, _ := policy.step(10); follow {
		t.Fatal("helper moved after owner left")
	}
	policy.ownerPresent = true
	if follow, _ := policy.step(11); follow {
		t.Fatal("rejoining activated a stale task")
	}
}

func TestTeammateFollowExpiresWithOneReply(t *testing.T) {
	policy := teammatePolicy{ownerPresent: true}
	policy.command(teammateOwner, followRequest, 10)
	if follow, reply := policy.step(10 + followTicks - 1); !follow || reply != "" {
		t.Fatal("follow expired before the bound")
	}
	if follow, reply := policy.step(10 + followTicks); follow || reply != timeoutReply {
		t.Fatalf("follow did not expire at its bound: %v, %q", follow, reply)
	}
	if follow, reply := policy.step(10 + followTicks + 1); follow || reply != "" {
		t.Fatalf("expired state repeated its action: %v, %q", follow, reply)
	}
}

func TestTeammateChatPreservesNativePlayerNameApartFromTrailingReset(t *testing.T) {
	if actual := teammateChatSender("PoppyGuest§r"); actual != teammateOwner {
		t.Fatalf("formatted owner name decoded as %q", actual)
	}
	if actual := teammateChatSender("CloverVisitor§r"); actual != teammateBystander {
		t.Fatalf("formatted bystander name decoded as %q", actual)
	}
}
