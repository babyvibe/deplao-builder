package login

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"maunium.net/go/mautrix/bridgev2"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/app"
	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/igjson"
)

// OrderKey serialises loginStart / loginSubmit / loginBack.
const OrderKey = "login"

const (
	maxInputFields = 16
	maxInputKey    = 128
	// reCAPTCHA tokens run to a few KiB.
	maxInputValue = 16 << 10
)

// StepTimeout bounds one login step; it stays below the RPC timeout so a
// stuck step unwinds here first.
var StepTimeout = 110 * time.Second

// Manager holds the login flow of the process (one at a time).
type Manager struct {
	app  *app.App
	deps func() Deps

	mu      sync.Mutex
	flow    *Flow
	ctx     context.Context
	stop    context.CancelFunc
	cancels []context.CancelCauseFunc
	last    *bridgev2.LoginStep
}

// NewManager creates a manager; deps is called for each new flow.
func NewManager(a *app.App, deps func() Deps) *Manager {
	m := &Manager{app: a, deps: deps}
	a.SetLoginActive(m.Active)
	return m
}

// Active reports a flow waiting for input.
func (m *Manager) Active() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.flow != nil
}

// Register adds loginStart, loginSubmit, loginBack and loginCancel with the
// network-backed flow.
func Register(srv *rpc.Server, a *app.App) *Manager {
	m := NewManager(a, func() Deps { return RealDeps(a) })
	m.Register(srv)
	return m
}

// Register adds the login methods to srv.
func (m *Manager) Register(srv *rpc.Server) {
	ordered := rpc.Ordered(func(json.RawMessage) string { return OrderKey })
	timeout := rpc.Timeout(StepTimeout + 10*time.Second)
	srv.Register("loginStart", func(ctx context.Context, params json.RawMessage) (any, error) {
		var p struct {
			Username string `json:"username"`
			Password string `json:"password"`
		}
		if err := rpc.Decode(params, &p); err != nil {
			return nil, err
		}
		return m.Start(p.Username, p.Password)
	}, ordered, timeout)
	srv.Register("loginSubmit", func(ctx context.Context, params json.RawMessage) (any, error) {
		var p struct {
			StepID string            `json:"stepId"`
			Input  map[string]string `json:"input"`
		}
		if err := rpc.Decode(params, &p); err != nil {
			return nil, err
		}
		return m.Submit(p.StepID, p.Input)
	}, ordered, timeout)
	srv.Register("loginBack", func(ctx context.Context, params json.RawMessage) (any, error) {
		var p struct {
			StepID string `json:"stepId"`
		}
		if err := rpc.Decode(params, &p); err != nil {
			return nil, err
		}
		return m.Back(p.StepID)
	}, ordered, timeout)
	// loginCancel is not ordered: it interrupts a running step.
	srv.Register("loginCancel", func(ctx context.Context, params json.RawMessage) (any, error) {
		m.Cancel()
		return struct{}{}, nil
	}, rpc.Timeout(10*time.Second))
}

// Start begins a new flow (dropping any previous one).
func (m *Manager) Start(username, password string) (*igjson.LoginResult, error) {
	username = strings.TrimSpace(username)
	if username == "" || password == "" {
		return nil, rpc.Errorf(rpc.CodeBadRequest, "credentials_missing: username and password are required")
	}
	if len(username) > maxInputKey*4 || len(password) > maxInputValue {
		return nil, rpc.Errorf(rpc.CodeBadRequest, "credentials_too_long: username or password is too long")
	}
	m.Cancel()
	flow := NewFlow(m.deps(), m.app.LoginDevice())
	m.mu.Lock()
	m.flow = flow
	m.ctx, m.stop = context.WithCancel(context.Background())
	m.mu.Unlock()
	return m.run(flow, func(ctx context.Context) (*bridgev2.LoginStep, error) {
		return flow.Start(ctx, username, password)
	})
}

// Submit answers the current step. Cookies steps take the window's values,
// display_and_wait steps an empty input (wait for the approval).
func (m *Manager) Submit(stepID string, input map[string]string) (*igjson.LoginResult, error) {
	if err := validateInput(input); err != nil {
		return nil, err
	}
	flow, last, err := m.current(stepID)
	if err != nil {
		return nil, err
	}
	if input == nil {
		input = map[string]string{}
	}
	if last.Type == bridgev2.LoginStepTypeCookies {
		return m.run(flow, func(ctx context.Context) (*bridgev2.LoginStep, error) {
			return flow.SubmitCookies(ctx, input)
		})
	}
	return m.run(flow, func(ctx context.Context) (*bridgev2.LoginStep, error) {
		return flow.SubmitUserInput(ctx, input)
	})
}

// Back is "Try another way" on a step with can_cancel.
func (m *Manager) Back(stepID string) (*igjson.LoginResult, error) {
	flow, _, err := m.current(stepID)
	if err != nil {
		return nil, err
	}
	return m.run(flow, flow.CancelStep)
}

// Cancel drops the flow and interrupts its running step.
func (m *Manager) Cancel() {
	m.mu.Lock()
	flow := m.flow
	m.closeLocked()
	m.mu.Unlock()
	if flow != nil {
		flow.Cancel()
	}
}

func (m *Manager) closeLocked() {
	for _, cancel := range m.cancels {
		cancel(context.Canceled)
	}
	if m.stop != nil {
		m.stop()
	}
	m.flow, m.ctx, m.stop, m.cancels, m.last = nil, nil, nil, nil, nil
}

func (m *Manager) current(stepID string) (*Flow, *bridgev2.LoginStep, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.flow == nil || m.last == nil {
		return nil, nil, errNoLogin
	}
	if stepID != "" && stepID != m.last.StepID {
		return nil, nil, errStaleStep
	}
	return m.flow, m.last, nil
}

// run executes one step on the flow context. Like the Messenger login
// helper, the step context is only cancelled on timeout or when the flow
// ends: Bloks timers started by a step keep using it in later steps.
func (m *Manager) run(flow *Flow, step func(context.Context) (*bridgev2.LoginStep, error)) (result *igjson.LoginResult, err error) {
	m.mu.Lock()
	if m.flow != flow || m.ctx == nil {
		m.mu.Unlock()
		return nil, errLoginCanceled
	}
	ctx, cancel := context.WithCancelCause(m.ctx)
	m.cancels = append(m.cancels, cancel)
	m.mu.Unlock()
	timer := time.AfterFunc(StepTimeout, func() { cancel(errStepTimeout) })
	defer timer.Stop()

	defer func() {
		if recovered := recover(); recovered != nil {
			m.app.Log().Errorf("panic in login step: %v", recovered)
			m.drop(flow)
			result, err = nil, rpc.Errorf(rpc.CodeInternal, "login_failed: internal login error")
		}
	}()
	next, stepErr := step(ctx)
	if stepErr != nil {
		if errors.Is(context.Cause(ctx), errStepTimeout) {
			stepErr = errStepTimeout
		}
		if !m.isCurrent(flow) {
			return nil, errLoginCanceled
		}
		m.drop(flow)
		return nil, MapLoginError(stepErr)
	}
	if next == nil {
		m.drop(flow)
		return nil, rpc.Errorf(rpc.CodeInternal, "login_failed: login step returned nothing")
	}
	if !m.isCurrent(flow) {
		return nil, errLoginCanceled
	}
	if next.Type == bridgev2.LoginStepTypeComplete {
		outcome := flow.Outcome()
		m.drop(flow)
		if outcome == nil {
			return nil, rpc.Errorf(rpc.CodeInternal, "login_failed: login finished without a session")
		}
		state, err := m.app.AdoptLogin(outcome)
		if err != nil {
			return nil, err
		}
		return &igjson.LoginResult{
			Step: ConvertStep(next),
			Account: &igjson.LoginAccount{
				IGID: outcome.IGID, FBID: outcome.FBID, Username: outcome.Username,
				FullName: outcome.FullName, AvatarURL: outcome.AvatarURL,
			},
			State: state,
		}, nil
	}
	m.mu.Lock()
	if m.flow == flow {
		m.last = next
	}
	m.mu.Unlock()
	return &igjson.LoginResult{Step: ConvertStep(next)}, nil
}

func (m *Manager) isCurrent(flow *Flow) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.flow == flow
}

func (m *Manager) drop(flow *Flow) {
	m.mu.Lock()
	if m.flow == flow {
		m.closeLocked()
	}
	m.mu.Unlock()
	flow.Cancel()
}

func validateInput(input map[string]string) error {
	if len(input) > maxInputFields {
		return rpc.Errorf(rpc.CodeBadRequest, "input_invalid: too many login inputs")
	}
	for key, value := range input {
		if key == "" || len(key) > maxInputKey || len(value) > maxInputValue {
			return rpc.Errorf(rpc.CodeBadRequest, "input_invalid: login input exceeds size limit")
		}
	}
	return nil
}
