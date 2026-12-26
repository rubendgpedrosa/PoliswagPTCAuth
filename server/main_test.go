package main

import "testing"

func TestEnvBool(t *testing.T) {
	for value, want := range map[string]bool{
		"true": true, "TRUE": true, "1": true, "yes": true, "on": true,
		"false": false, "0": false, "no": false, "Off": false, " false ": false,
		"flase": false, // a typing error must not leave local workers on
	} {
		t.Setenv("TEST_BOOL", value)
		if got := envBool("TEST_BOOL", !want); got != want {
			t.Errorf("envBool(%q) = %v, want %v", value, got, want)
		}
	}
	t.Setenv("TEST_BOOL", "")
	if !envBool("TEST_BOOL", true) || envBool("TEST_BOOL", false) {
		t.Error("an empty value must give the default")
	}
}
