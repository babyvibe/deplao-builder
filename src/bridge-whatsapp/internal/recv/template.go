package recv

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"go.mau.fi/whatsmeow/proto/waE2E"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

// maxCarouselCards bounds how many carousel cards add their text to the body.
const maxCarouselCards = 10

// card collects the readable parts of a business / interactive message
// before they are written to a wajson.Message.
type card struct {
	kind    string
	title   string
	body    string
	footer  string
	buttons []wajson.TemplateButton
	rows    []wajson.TemplateRow
	media   headerMedia
}

// headerMedia is the media a template header can carry (at most one is set).
type headerMedia struct {
	image    *waE2E.ImageMessage
	video    *waE2E.VideoMessage
	document *waE2E.DocumentMessage
	location *waE2E.LocationMessage
}

func (h headerMedia) present() bool {
	return h.image != nil || h.video != nil || h.document != nil || h.location != nil
}

func (cd *card) addButton(b wajson.TemplateButton) {
	if b.Text == "" && b.URL == "" && b.Phone == "" && b.Code == "" {
		return
	}
	cd.buttons = append(cd.buttons, b)
}

func (cd *card) addRow(r wajson.TemplateRow) {
	if r.Title == "" && r.Description == "" {
		return
	}
	cd.rows = append(cd.rows, r)
}

// apply writes the card into msg: the body becomes the text (the title when
// there is no body), header media becomes the usual attachment or location
// and the rest goes to msg.Template. It returns false, leaving msg alone,
// when the card has nothing to show.
func (cd *card) apply(msg *wajson.Message) bool {
	title, body := cd.title, cd.body
	if body == "" {
		body, title = title, ""
	}
	if body == "" && title == "" && cd.footer == "" && len(cd.buttons) == 0 && len(cd.rows) == 0 && !cd.media.present() {
		return false
	}
	msg.Type = wajson.TypeText
	msg.Text = body
	m := cd.media
	switch {
	case m.image != nil:
		msg.Type = wajson.TypeImage
		msg.Attachments = append(msg.Attachments, imageAttachment(m.image))
	case m.video != nil:
		a := videoAttachment(m.video)
		msg.Type = a.Kind
		msg.Attachments = append(msg.Attachments, a)
	case m.document != nil:
		msg.Type = wajson.TypeDocument
		msg.Attachments = append(msg.Attachments, documentAttachment(m.document))
	case m.location != nil:
		msg.Type = wajson.TypeLocation
		msg.Location = locationOf(m.location)
	}
	msg.Template = &wajson.Template{Kind: cd.kind, Title: title, Footer: cd.footer, Buttons: cd.buttons, Rows: cd.rows}
	return true
}

// businessContent converts business and interactive messages (templates,
// buttons, lists, interactive cards, products, orders) into readable
// content. It returns false when m holds none of them or they carry nothing
// to show, so the caller keeps the unsupported placeholder. Like contentOf
// it has no side effects: quote previews use it too.
func businessContent(msg *wajson.Message, m *waE2E.Message) (*waE2E.ContextInfo, bool) {
	var cd *card
	var ctxInfo *waE2E.ContextInfo
	switch {
	case m.GetTemplateMessage() != nil:
		x := m.GetTemplateMessage()
		cd, ctxInfo = templateCard(x, wajson.TemplateKindTemplate), x.GetContextInfo()
	case m.GetHighlyStructuredMessage().GetHydratedHsm() != nil:
		x := m.GetHighlyStructuredMessage().GetHydratedHsm()
		cd, ctxInfo = templateCard(x, wajson.TemplateKindHSM), x.GetContextInfo()
	case m.GetButtonsMessage() != nil:
		x := m.GetButtonsMessage()
		cd, ctxInfo = buttonsCard(x), x.GetContextInfo()
	case m.GetListMessage() != nil:
		x := m.GetListMessage()
		cd, ctxInfo = listCard(x), x.GetContextInfo()
	case m.GetInteractiveMessage() != nil:
		x := m.GetInteractiveMessage()
		cd, ctxInfo = interactiveCard(x), x.GetContextInfo()
	case m.GetProductMessage() != nil:
		x := m.GetProductMessage()
		cd, ctxInfo = productCard(x), x.GetContextInfo()
	case m.GetOrderMessage() != nil:
		x := m.GetOrderMessage()
		cd, ctxInfo = orderCard(x), x.GetContextInfo()
	default:
		return nil, false
	}
	if cd == nil || !cd.apply(msg) {
		return nil, false
	}
	return ctxInfo, true
}

// templateCard reads a TemplateMessage: the hydrated template when present
// (the texts are final, no placeholders left), else the interactive message
// template. The old non-hydrated four row template only holds placeholders
// of a template the client looks up itself, so it is not readable.
func templateCard(x *waE2E.TemplateMessage, kind string) *card {
	h := x.GetHydratedTemplate()
	if h == nil {
		h = x.GetHydratedFourRowTemplate()
	}
	if h != nil {
		return hydratedCard(h, kind)
	}
	if im := x.GetInteractiveMessageTemplate(); im != nil {
		cd := interactiveCard(im)
		cd.kind = kind
		return cd
	}
	return nil
}

func hydratedCard(h *waE2E.TemplateMessage_HydratedFourRowTemplate, kind string) *card {
	cd := &card{
		kind:   kind,
		title:  h.GetHydratedTitleText(),
		body:   h.GetHydratedContentText(),
		footer: h.GetHydratedFooterText(),
		media: headerMedia{
			image: h.GetImageMessage(), video: h.GetVideoMessage(), document: h.GetDocumentMessage(), location: h.GetLocationMessage(),
		},
	}
	for _, b := range h.GetHydratedButtons() {
		switch {
		case b.GetQuickReplyButton() != nil:
			cd.addButton(wajson.TemplateButton{Kind: wajson.ButtonReply, Text: b.GetQuickReplyButton().GetDisplayText()})
		case b.GetUrlButton() != nil:
			u := b.GetUrlButton()
			cd.addButton(wajson.TemplateButton{Kind: wajson.ButtonURL, Text: u.GetDisplayText(), URL: firstNonEmpty(u.GetURL(), u.GetConsentedUsersURL())})
		case b.GetCallButton() != nil:
			cb := b.GetCallButton()
			cd.addButton(wajson.TemplateButton{Kind: wajson.ButtonCall, Text: cb.GetDisplayText(), Phone: digits(cb.GetPhoneNumber())})
		}
	}
	return cd
}

func buttonsCard(x *waE2E.ButtonsMessage) *card {
	cd := &card{
		kind:   wajson.TemplateKindButtons,
		title:  x.GetText(),
		body:   x.GetContentText(),
		footer: x.GetFooterText(),
		media: headerMedia{
			image: x.GetImageMessage(), video: x.GetVideoMessage(), document: x.GetDocumentMessage(), location: x.GetLocationMessage(),
		},
	}
	for _, b := range x.GetButtons() {
		text := b.GetButtonText().GetDisplayText()
		if nf := b.GetNativeFlowInfo(); nf != nil {
			if text == "" {
				text = jsonString(parseParams(nf.GetParamsJSON()), "display_text")
			}
			cd.addButton(wajson.TemplateButton{Kind: wajson.ButtonOther, Text: text})
			continue
		}
		cd.addButton(wajson.TemplateButton{Kind: wajson.ButtonReply, Text: text})
	}
	return cd
}

func listCard(x *waE2E.ListMessage) *card {
	cd := &card{kind: wajson.TemplateKindList, title: x.GetTitle(), body: x.GetDescription(), footer: x.GetFooterText()}
	cd.addButton(wajson.TemplateButton{Kind: wajson.ButtonList, Text: x.GetButtonText()})
	for _, s := range x.GetSections() {
		for _, r := range s.GetRows() {
			cd.addRow(wajson.TemplateRow{Title: r.GetTitle(), Description: r.GetDescription(), Section: s.GetTitle()})
		}
	}
	return cd
}

func interactiveCard(x *waE2E.InteractiveMessage) *card {
	cd := &card{kind: wajson.TemplateKindInteractive, body: x.GetBody().GetText(), footer: x.GetFooter().GetText()}
	if h := x.GetHeader(); h != nil {
		cd.title = joinNonEmpty("\n", h.GetTitle(), h.GetSubtitle())
		cd.media = headerMedia{
			image: h.GetImageMessage(), video: h.GetVideoMessage(), document: h.GetDocumentMessage(), location: h.GetLocationMessage(),
		}
		// A product card header: its picture and name stand in for a missing header.
		if p := h.GetProductMessage().GetProduct(); p != nil {
			if !cd.media.present() {
				cd.media.image = p.GetProductImage()
			}
			if cd.title == "" {
				cd.title = p.GetTitle()
			}
		}
	}
	for _, b := range x.GetNativeFlowMessage().GetButtons() {
		cd.addNativeFlowButton(b.GetName(), b.GetButtonParamsJSON())
	}
	// Carousel: each slide adds its body text as an extra line.
	for i, slide := range x.GetCarouselMessage().GetCards() {
		if i >= maxCarouselCards {
			break
		}
		cd.body = joinNonEmpty("\n", cd.body, slide.GetBody().GetText())
	}
	return cd
}

// addNativeFlowButton adds one button of an interactive message. The label,
// link, number or code sit in the button's JSON parameters.
func (cd *card) addNativeFlowButton(name, paramsJSON string) {
	params := parseParams(paramsJSON)
	btn := wajson.TemplateButton{Kind: wajson.ButtonOther, Text: jsonString(params, "display_text")}
	switch name {
	case "cta_url":
		btn.Kind = wajson.ButtonURL
		btn.URL = firstNonEmpty(jsonString(params, "url"), jsonString(params, "merchant_url"))
	case "cta_call":
		btn.Kind = wajson.ButtonCall
		btn.Phone = digits(jsonString(params, "phone_number"))
	case "cta_copy":
		btn.Kind = wajson.ButtonCopy
		btn.Code = jsonString(params, "copy_code")
	case "quick_reply":
		btn.Kind = wajson.ButtonReply
	case "single_select":
		// A business list sent as a native flow: the button opens the rows.
		btn.Kind = wajson.ButtonList
		btn.Text = firstNonEmpty(jsonString(params, "title"), btn.Text)
		for _, r := range selectRows(params) {
			cd.addRow(r)
		}
	}
	cd.addButton(btn)
}

// selectRows reads the sections of a single_select native flow button.
func selectRows(params map[string]any) []wajson.TemplateRow {
	var rows []wajson.TemplateRow
	sections, _ := params["sections"].([]any)
	for _, s := range sections {
		sec, _ := s.(map[string]any)
		items, _ := sec["rows"].([]any)
		for _, it := range items {
			row, _ := it.(map[string]any)
			rows = append(rows, wajson.TemplateRow{
				Title: jsonString(row, "title"), Description: jsonString(row, "description"), Section: jsonString(sec, "title"),
			})
		}
	}
	return rows
}

// productCard reads a catalog item (or a whole catalog) shared in a chat.
// The business text, the description and the price form the body.
func productCard(x *waE2E.ProductMessage) *card {
	cd := &card{kind: wajson.TemplateKindProduct, footer: x.GetFooter()}
	switch {
	case x.GetProduct() != nil:
		p := x.GetProduct()
		cd.title = p.GetTitle()
		cd.media.image = p.GetProductImage()
		cd.body = joinNonEmpty("\n", x.GetBody(), p.GetDescription(), priceLine(p))
	case x.GetCatalog() != nil:
		c := x.GetCatalog()
		cd.title = c.GetTitle()
		cd.media.image = c.GetCatalogImage()
		cd.body = joinNonEmpty("\n", x.GetBody(), c.GetDescription())
	default:
		cd.body = x.GetBody()
	}
	return cd
}

// priceLine renders the price of a product; a sale price comes first with the
// regular price struck through (WhatsApp markup).
func priceLine(p *waE2E.ProductMessage_ProductSnapshot) string {
	price := formatAmount1000(p.GetCurrencyCode(), p.GetPriceAmount1000())
	sale := formatAmount1000(p.GetCurrencyCode(), p.GetSalePriceAmount1000())
	switch {
	case sale == "" || sale == price:
		return price
	case price == "":
		return sale
	}
	return sale + " ~" + price + "~"
}

// orderCard reads a cart sent to a business: the order title, the customer's
// note, then the item count and total in one language neutral line
// ("×3 · 250000 VND").
func orderCard(x *waE2E.OrderMessage) *card {
	var summary []string
	if n := x.GetItemCount(); n > 0 {
		summary = append(summary, "×"+strconv.Itoa(int(n)))
	}
	if total := formatAmount1000(x.GetTotalCurrencyCode(), x.GetTotalAmount1000()); total != "" {
		summary = append(summary, total)
	}
	return &card{
		kind:  wajson.TemplateKindOrder,
		title: x.GetOrderTitle(),
		body:  joinNonEmpty("\n", x.GetMessage(), strings.Join(summary, " · ")),
	}
}

// formatAmount1000 renders a WhatsApp amount (thousandths of the currency
// unit) as "12.5 USD"; zero or negative amounts give "".
func formatAmount1000(code string, amount int64) string {
	if amount <= 0 {
		return ""
	}
	s := strconv.FormatInt(amount/1000, 10)
	if frac := amount % 1000; frac != 0 {
		s += "." + strings.TrimRight(fmt.Sprintf("%03d", frac), "0")
	}
	if code != "" {
		s += " " + code
	}
	return s
}

// parseParams decodes the JSON parameters of a native flow button; invalid
// JSON gives nil (reading from a nil map is fine).
func parseParams(raw string) map[string]any {
	if raw == "" {
		return nil
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return nil
	}
	return out
}

func jsonString(m map[string]any, key string) string {
	s, _ := m[key].(string)
	return s
}

func joinNonEmpty(sep string, parts ...string) string {
	var kept []string
	for _, p := range parts {
		if p != "" {
			kept = append(kept, p)
		}
	}
	return strings.Join(kept, sep)
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}

// digits keeps only the decimal digits of s (phone numbers: no +, spaces or dashes).
func digits(s string) string {
	return strings.Map(func(r rune) rune {
		if r >= '0' && r <= '9' {
			return r
		}
		return -1
	}, s)
}
