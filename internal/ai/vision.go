package ai

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"portfolio/internal/attachments"
)

const visionPrivacyMessage = "隐私脱敏模式已开启：为防截图夹带账户金额，识图拆卡请先关闭隐私模式或改用纯文字拆卡"

func (s service) generateImage(ctx context.Context, prompt string, input any, attachmentID string, out any) (bool, error) {
	zen, err := s.zenMode(ctx)
	if err != nil {
		return zen, err
	}
	if zen {
		return true, &configInputError{visionPrivacyMessage}
	}
	var path, sha, mime string
	var size int64
	err = s.database.QueryRowContext(ctx, "SELECT rel_path,sha256,mime_type,size_bytes FROM attachments WHERE id=?", attachmentID).Scan(&path, &sha, &mime, &size)
	if errors.Is(err, sql.ErrNoRows) {
		return false, &gatewayError{http.StatusNotFound, "NOT_FOUND", "附件不存在"}
	}
	if err != nil {
		return false, err
	}
	if size <= 0 || size > attachments.MaxImageBytes {
		return false, &configInputError{"图片大小无效"}
	}
	file, err := attachments.OpenContent(s.stateDir, path, sha, mime)
	if err != nil {
		return false, err
	}
	defer file.Close()
	actualMime, actualSHA, actualSize, err := attachments.Inspect(file)
	if err != nil || actualMime != mime || actualSHA != sha || actualSize != size {
		return false, &configInputError{"附件内容与元数据不匹配"}
	}
	data, err := io.ReadAll(io.LimitReader(file, attachments.MaxImageBytes+1))
	if err != nil {
		return false, err
	}
	if len(data) > attachments.MaxImageBytes {
		return false, &configInputError{"图片过大"}
	}
	raw, err := json.Marshal(input)
	if err != nil {
		return false, err
	}
	p, err := s.resolve(ctx)
	if err != nil {
		return false, err
	}
	content, err := s.completeMessages(ctx, p, []chatMessage{{Role: "system", Content: prompt}, {Role: "user", Content: string(raw), ImageURL: "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data)}}, true, 0)
	if err != nil {
		return false, err
	}
	zen, err = s.zenMode(ctx)
	if err != nil {
		return zen, err
	}
	checked, err := verifyNarrativeNumbers([]byte(content), raw, zen)
	if err != nil {
		return zen, err
	}
	if decodeStrict(checked, out) != nil {
		return zen, upstream("模型返回不符合字段契约的 JSON")
	}
	return zen, nil
}
