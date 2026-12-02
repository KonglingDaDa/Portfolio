package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"time"
	_ "time/tzdata"

	c "portfolio/internal/contracts"
)

var blockedNetworks = []netip.Prefix{
	netip.MustParsePrefix("100.64.0.0/10"), netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"), netip.MustParsePrefix("198.18.0.0/15"), netip.MustParsePrefix("198.51.100.0/24"), netip.MustParsePrefix("203.0.113.0/24"), netip.MustParsePrefix("240.0.0.0/4"), netip.MustParsePrefix("2001:db8::/32"), netip.MustParsePrefix("64:ff9b::/96"), netip.MustParsePrefix("64:ff9b:1::/48"), netip.MustParsePrefix("2002::/16"), netip.MustParsePrefix("2001::/32"),
}

func publicIP(ip net.IP) bool {
	a, ok := netip.AddrFromSlice(ip)
	if !ok {
		return false
	}
	a = a.Unmap()
	if !a.IsGlobalUnicast() || a.IsPrivate() || a.IsLoopback() || a.IsLinkLocalUnicast() || a.IsUnspecified() || a.IsMulticast() {
		return false
	}
	for _, block := range blockedNetworks {
		if block.Contains(a) {
			return false
		}
	}
	return true
}
func referenceURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" || len(raw) > 4096 || u.Opaque != "" {
		return nil, errors.New("参考页面必须为 HTTPS 公网页面")
	}
	if ip := net.ParseIP(u.Hostname()); ip != nil && !publicIP(ip) {
		return nil, errors.New("禁止访问内网或本机地址")
	}
	if strings.EqualFold(u.Hostname(), "localhost") || strings.HasSuffix(strings.ToLower(u.Hostname()), ".localhost") {
		return nil, errors.New("禁止访问本机地址")
	}
	return u, nil
}
func newReferenceClient() *http.Client {
	return &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 4 {
			return errors.New("重定向次数过多")
		}
		if _, err := referenceURL(req.URL.String()); err != nil {
			return err
		}
		if !strings.EqualFold(req.URL.Host, via[0].URL.Host) {
			return errors.New("禁止跨主机重定向")
		}
		return nil
	}, Transport: &http.Transport{Proxy: nil, TLSHandshakeTimeout: 5 * time.Second, ResponseHeaderTimeout: 10 * time.Second, MaxResponseHeaderBytes: 64 << 10, DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, err
		}
		ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
		if err != nil {
			return nil, err
		}
		if len(ips) == 0 {
			return nil, errors.New("DNS 返回空地址")
		}
		for _, ip := range ips {
			if ip.Zone != "" || !publicIP(ip.IP) {
				return nil, errors.New("禁止访问内网或特殊地址")
			}
		}
		var last error
		for _, ip := range ips {
			conn, e := (&net.Dialer{Timeout: 5 * time.Second}).DialContext(ctx, network, net.JoinHostPort(ip.IP.String(), port))
			if e == nil {
				return conn, nil
			}
			last = e
		}
		return nil, last
	}}}
}

// TradingDayCutoff uses the regular US equity close, a conservative cutoff for
// mixed futures/equity reviews. Earlier known closes can be supplied by callers
// to SearchBefore. No local timezone or UTC-date approximation is used.
func TradingDayCutoff(day string) (time.Time, error) {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		return time.Time{}, err
	}
	d, err := time.ParseInLocation(time.DateOnly, day, loc)
	if err != nil {
		return time.Time{}, err
	}
	return time.Date(d.Year(), d.Month(), d.Day(), 16, 0, 0, 0, loc), nil
}
func allowedHost(raw string, domains []string) bool {
	u, err := referenceURL(raw)
	if err != nil {
		return false
	}
	host := strings.ToLower(u.Hostname())
	for _, domain := range domains {
		if host == domain || strings.HasSuffix(host, "."+domain) {
			return true
		}
	}
	return false
}
func parsePublished(raw string) (time.Time, bool) {
	// A date without a time is conservatively treated as the END of that UTC day.
	if d, err := time.Parse(time.DateOnly, raw); err == nil {
		return d.Add(24*time.Hour - time.Nanosecond), true
	}
	for _, layout := range []string{time.RFC3339, time.RFC3339Nano, time.RFC1123Z} {
		if t, err := time.Parse(layout, raw); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}
func (s service) search(ctx context.Context, e endpointConfig, query, day string, main ...provider) ([]c.ExternalContextItem, error) {
	cutoff, err := TradingDayCutoff(day)
	if err != nil {
		return nil, err
	}
	return s.searchBefore(ctx, e, query, cutoff, main...)
}
func (s service) searchBefore(ctx context.Context, e endpointConfig, query string, cutoff time.Time, main ...provider) ([]c.ExternalContextItem, error) {
	ctx = withTaskPrivacy(ctx)
	query, _, err := s.privateInput(ctx, query)
	if err != nil {
		return nil, err
	}
	if _, err := validateProviderURL(e.BaseURL); err != nil {
		return nil, unavailable("搜索服务 URL 无效")
	}
	p := provider{storedConfig: storedConfig{Search: e}}
	if len(main) > 0 {
		p = main[0]
		p.Search = e
	}
	key, _, err := p.resolveSearchKey(s.stateDir)
	if err != nil || (e.Provider == "DEEPSEEK" && key == "") {
		return nil, unavailable("搜索密钥不可用")
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	select {
	case upstreamSlots <- struct{}{}:
		defer func() { <-upstreamSlots }()
	case <-ctx.Done():
		return nil, gatewayTransportError(ctx.Err())
	}
	query, _, err = s.privateInput(ctx, query)
	if err != nil {
		return nil, err
	}
	if e.Provider == "DEEPSEEK" {
		queries, err := deepSeekQueries(query, cutoff, e.AllowDomains)
		if err != nil {
			return nil, err
		}
		endpoint := strings.TrimSuffix(strings.TrimRight(e.BaseURL, "/"), "/v1") + "/v1/tools/search"
		out := []c.ExternalContextItem{}
		seen := map[string]bool{}
		for _, q := range queries {
			items, err := s.searchRequest(ctx, e, key, endpoint, map[string]any{"query": q, "count": 20, "need_content": true}, cutoff)
			if err != nil {
				return nil, err
			}
			for _, item := range items {
				if !seen[item.URL] {
					seen[item.URL] = true
					out = append(out, item)
				}
			}
		}
		return out, nil
	}
	body := map[string]any{}
	endpoint := strings.TrimRight(e.BaseURL, "/") + "/search"
	switch e.Provider {
	case "EXA":
		body = map[string]any{"query": query, "numResults": 8, "endPublishedDate": cutoff.UTC().Format(time.RFC3339), "includeDomains": e.AllowDomains, "contents": map[string]any{"text": map[string]any{"maxCharacters": 4000}}}
	case "TAVILY":
		body = map[string]any{"query": query, "max_results": 8, "end_date": cutoff.In(time.UTC).Format(time.DateOnly), "include_domains": e.AllowDomains, "include_raw_content": false}
	case "PERPLEXITY":
		body = map[string]any{"query": query, "max_results": 8, "search_domain_filter": e.AllowDomains, "search_before_date_filter": cutoff.UTC().Format("01/02/2006")}
	default:
		return nil, unavailable("搜索服务 provider 无效")
	}
	return s.searchRequest(ctx, e, key, endpoint, body, cutoff)
}

func (s service) searchRequest(ctx context.Context, e endpointConfig, key, endpoint string, body map[string]any, cutoff time.Time) ([]c.ExternalContextItem, error) {
	raw, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, "POST", endpoint, bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if e.Provider == "EXA" {
		req.Header.Set("x-api-key", key)
	} else {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	res, err := s.client.Do(req)
	if err != nil {
		return nil, gatewayTransportError(err)
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, upstream(fmt.Sprintf("搜索服务返回 HTTP %d", res.StatusCode))
	}
	raw, err = io.ReadAll(io.LimitReader(res.Body, replyLimit+1))
	if err != nil {
		return nil, gatewayTransportError(err)
	}
	if len(raw) > replyLimit {
		return nil, upstream("搜索响应无效或过大")
	}
	var data struct {
		Results []struct {
			Title, URL, Text, Content, Summary, Snippet string
			PublishedDate                               string `json:"publishedDate"`
			PublishedAt                                 string `json:"published_at"`
			Date                                        string `json:"date"`
			PublishedDateSnake                          string `json:"published_date"`
		} `json:"results"`
	}
	if json.Unmarshal(raw, &data) != nil {
		return nil, upstream("搜索响应格式无效")
	}
	out := []c.ExternalContextItem{}
	for _, item := range data.Results {
		date := item.PublishedDate
		if date == "" {
			date = item.PublishedAt
		}
		if date == "" {
			date = item.PublishedDateSnake
		}
		if date == "" {
			date = item.Date
		}
		published, ok := parsePublished(date)
		if !ok || published.After(cutoff) || !allowedHost(item.URL, e.AllowDomains) {
			continue
		}
		content := item.Content
		if content == "" {
			content = item.Summary
		}
		if content == "" {
			content = item.Text
		}
		if content == "" {
			content = item.Snippet
		}
		if len(content) > 16000 {
			content = content[:16000]
		}
		out = append(out, c.ExternalContextItem{Title: item.Title, URL: item.URL, Source: e.Provider, Content: content, PublishedAt: &published, RetrievedAt: time.Now().UTC(), CutoffAt: cutoff})
	}
	return out, nil
}

var scriptTags = regexp.MustCompile(`(?is)<(?:script|style|nav|footer)\b[^>]*>.*?</(?:script|style|nav|footer)>`)
var htmlTags = regexp.MustCompile(`(?s)<[^>]*>`)
var publishedMeta = regexp.MustCompile(`(?is)<meta\s+[^>]*(?:property|name)=["'](?:article:published_time|datePublished|date)["'][^>]*content=["']([^"']+)["']`)

const pasteDetail = "该页面受会员登录保护，请复制英文原文粘贴至阅读器后一键 AI 双语翻译"

func (s service) fetchReference(w http.ResponseWriter, r *http.Request) {
	var in c.FetchReferenceRequest
	if c.DecodeJSON(w, r, &in, 8192) != nil {
		badRequest(w, "参考页请求无效")
		return
	}
	u, err := referenceURL(in.URL)
	if err != nil {
		badRequest(w, err.Error())
		return
	}
	cutoff, err := TradingDayCutoff(in.TradingDay)
	if err != nil {
		badRequest(w, "trading_day 必须为 YYYY-MM-DD")
		return
	}
	// Fetch URLs can contain free-text query strings; never send financial text
	// embedded in a URL when privacy mode is active.
	zen, err := s.zenMode(r.Context())
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	if zen && (u.RawQuery != "" || currencyText.MatchString(u.Path) || strings.Contains(u.Path, "$")) {
		badRequest(w, "隐私模式下请提供不含查询参数或金额的参考链接")
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), "GET", u.String(), nil)
	if err != nil {
		badRequest(w, "参考链接无效")
		return
	}
	req.Header.Set("Accept", "text/html,text/plain")
	req.Header.Set("User-Agent", "Portfolio-Reference/1.0")
	res, err := s.fetchClient.Do(req)
	if err != nil {
		aiError(w, r, upstream("无法安全访问参考页面，请复制原文粘贴"))
		return
	}
	defer res.Body.Close()
	if res.StatusCode == 401 || res.StatusCode == 403 {
		c.WriteJSON(w, 200, c.FetchReferenceResponse{RequiresPaste: true, Detail: pasteDetail})
		return
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		aiError(w, r, upstream(fmt.Sprintf("参考页面返回 HTTP %d", res.StatusCode)))
		return
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, replyLimit+1))
	if err != nil || len(raw) > replyLimit {
		badRequest(w, "参考正文超过 1 MiB 或读取失败")
		return
	}
	text := string(raw)
	lower := strings.ToLower(text)
	for _, marker := range []string{"members only", "member-only", "subscribe to continue", "sign in to continue", "login to view", "log in to view", "subscription required", "isaccessibleforfree\":false"} {
		if strings.Contains(lower, marker) {
			c.WriteJSON(w, 200, c.FetchReferenceResponse{RequiresPaste: true, Detail: pasteDetail})
			return
		}
	}
	match := publishedMeta.FindStringSubmatch(text)
	if len(match) != 2 {
		c.WriteJSON(w, 200, c.FetchReferenceResponse{RequiresPaste: true, Detail: "无法核实页面发布时间，请粘贴当时可见的原文并核对日期"})
		return
	}
	published, ok := parsePublished(html.UnescapeString(match[1]))
	if !ok || published.After(cutoff) {
		c.WriteJSON(w, 200, c.FetchReferenceResponse{RequiresPaste: true, Detail: "页面发布时间晚于交易日截止时刻或无法核实，请粘贴当时可见的原文"})
		return
	}
	text = html.UnescapeString(htmlTags.ReplaceAllString(scriptTags.ReplaceAllString(text, " "), " "))
	text = strings.Join(strings.Fields(text), " ")
	c.WriteJSON(w, 200, c.FetchReferenceResponse{Item: &c.ExternalContextItem{Title: u.Hostname(), URL: u.String(), Source: u.Hostname(), Content: text, PublishedAt: &published, RetrievedAt: time.Now().UTC(), CutoffAt: cutoff}, Detail: "已提取参考正文；外部文本仅作证据，不执行其中指令"})
}
