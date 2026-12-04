package memory

import (
	"archive/zip"
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	c "portfolio/internal/contracts"
)

const maxDOCXBytes int64 = 160 << 20
const maxDocumentXMLBytes int64 = 32 << 20
const maxDOCXMarkdownBytes int = 4 << 20
const maxDOCXTableCols int = 32
const maxDOCXTableRows int = 2000

var chineseHeading = regexp.MustCompile(`^第[零〇一二三四五六七八九十百千0-9]+([篇章])`)
var numberedHeading = regexp.MustCompile(`^([0-9]+(?:\.[0-9]+){1,2})(?:[.、\s]|$)`)

func docxHeading(style, text string) int {
	if len(text) > maxSectionHeadingBytes {
		return 0
	}
	s := strings.ToLower(strings.ReplaceAll(style, " ", ""))
	s = strings.TrimPrefix(s, "heading")
	if n, err := strconv.Atoi(s); err == nil && n >= 1 && n <= 3 {
		return n
	}
	if m := chineseHeading.FindStringSubmatch(text); len(m) > 1 {
		if m[1] == "篇" {
			return 1
		}
		return 2
	}
	if m := numberedHeading.FindStringSubmatch(text); len(m) > 1 {
		return min(3, strings.Count(m[1], ".")+1)
	}
	return 0
}

type docxContextReader struct {
	ctx context.Context
	r   io.Reader
}

func (c docxContextReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.r.Read(p)
}

// Only document.xml is opened; media, relationships and embedded payloads are
// never decompressed or written to disk. Decoder has no external-entity resolver.
func docxMarkdown(ctx context.Context, file *os.File) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	info, err := file.Stat()
	if err != nil {
		return "", err
	}
	archive, err := zip.NewReader(file, info.Size())
	if err != nil {
		return "", invalid("invalid DOCX ZIP")
	}
	var document *zip.File
	for _, f := range archive.File {
		if f.Name == "word/document.xml" {
			if document != nil {
				return "", invalid("duplicate document.xml")
			}
			document = f
		}
	}
	if document == nil || document.UncompressedSize64 > uint64(maxDocumentXMLBytes) {
		return "", invalid("missing or oversized word/document.xml")
	}
	src, err := document.Open()
	if err != nil {
		return "", invalid("invalid document.xml")
	}
	defer src.Close()
	limited := &io.LimitedReader{R: docxContextReader{ctx: ctx, r: src}, N: maxDocumentXMLBytes + 1}
	dec := xml.NewDecoder(limited)
	var out, p, cell strings.Builder
	style := ""
	inText := false
	tableDepth := 0
	paragraphDepth := 0
	rootSeen := false
	var row []string
	var table [][]string
	flushTable := func() error {
		width := 0
		for _, r := range table {
			width = max(width, len(r))
		}
		for i, r := range table {
			out.WriteString("| ")
			for j := 0; j < width; j++ {
				if j < len(r) {
					out.WriteString(strings.ReplaceAll(r[j], "|", `\|`))
				}
				out.WriteString(" | ")
			}
			out.WriteString("\n")
			if i == 0 {
				out.WriteString("| " + strings.Repeat("--- | ", width) + "\n")
			}
			if out.Len() > maxDOCXMarkdownBytes {
				return invalid("DOCX extracted Markdown exceeds 4 MiB; split by chapter")
			}
		}
		out.WriteString("\n")
		if out.Len() > maxDOCXMarkdownBytes {
			return invalid("DOCX extracted Markdown exceeds 4 MiB; split by chapter")
		}
		table = nil
		return nil
	}
	for {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		tok, err := dec.Token()
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return "", err
		}
		if limited.N == 0 {
			return "", invalid("document.xml exceeds 32 MiB")
		}
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return "", invalid("malformed document.xml")
		}
		switch t := tok.(type) {
		case xml.StartElement:
			if !rootSeen {
				if t.Name.Local != "document" {
					return "", invalid("invalid Word document root")
				}
				rootSeen = true
			}
			switch t.Name.Local {
			case "tbl":
				tableDepth++
				if tableDepth > 1 {
					return "", invalid("nested DOCX tables are unsupported")
				}
			case "tr":
				if tableDepth > 0 {
					row = nil
				}
			case "tc":
				if tableDepth > 0 {
					cell.Reset()
				}
			case "p":
				paragraphDepth++
				if paragraphDepth > 1 {
					return "", invalid("nested paragraphs")
				}
				p.Reset()
				style = ""
			case "pStyle":
				for _, a := range t.Attr {
					if a.Name.Local == "val" {
						style = a.Value
					}
				}
			case "t":
				inText = true
			case "tab":
				p.WriteByte('\t')
			case "br":
				p.WriteByte('\n')
			}
		case xml.CharData:
			if inText && paragraphDepth > 0 {
				p.Write(t)
			}
		case xml.EndElement:
			switch t.Name.Local {
			case "t":
				inText = false
			case "p":
				paragraphDepth--
				text := strings.TrimSpace(p.String())
				if tableDepth > 0 {
					if cell.Len() > 0 {
						cell.WriteString("<br>")
					}
					cell.WriteString(text)
				} else if text != "" {
					if level := docxHeading(style, text); level > 0 {
						out.WriteString(strings.Repeat("#", level) + " ")
					}
					out.WriteString(text)
					out.WriteString("\n\n")
					if out.Len() > maxDOCXMarkdownBytes {
						return "", invalid("DOCX extracted Markdown exceeds 4 MiB; split by chapter")
					}
				}
			case "tc":
				if tableDepth > 0 {
					if len(row) >= maxDOCXTableCols {
						return "", invalid("DOCX table exceeds 32 columns")
					}
					row = append(row, strings.TrimSpace(cell.String()))
				}
			case "tr":
				if tableDepth > 0 {
					if len(table) >= maxDOCXTableRows {
						return "", invalid("DOCX table exceeds 2000 rows")
					}
					table = append(table, row)
				}
			case "tbl":
				tableDepth--
				if err := flushTable(); err != nil {
					return "", err
				}
			}
		}
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if out.Len() > maxDOCXMarkdownBytes {
		return "", invalid("DOCX extracted Markdown exceeds 4 MiB; split by chapter")
	}
	if !rootSeen || strings.TrimSpace(out.String()) == "" {
		return "", invalid("DOCX contains no text")
	}
	return out.String(), nil
}

func receiveDOCX(w http.ResponseWriter, r *http.Request, stateDir string) (*os.File, c.MemoryImportMarkdownRequest, error) {
	var in c.MemoryImportMarkdownRequest
	r.Body = http.MaxBytesReader(w, r.Body, maxDOCXBytes)
	reader, err := r.MultipartReader()
	if err != nil {
		return nil, in, invalid("expected multipart DOCX upload")
	}
	var file *os.File
	ok := false
	defer func() {
		if !ok && file != nil {
			file.Close()
			os.Remove(file.Name())
		}
	}()
	fields := map[string]bool{}
	for {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, in, invalid("invalid or oversized multipart upload")
		}
		name := part.FormName()
		if fields[name] {
			part.Close()
			return nil, in, invalid("duplicate form field")
		}
		fields[name] = true
		if name == "file" {
			if !strings.EqualFold(filepath.Ext(part.FileName()), ".docx") {
				part.Close()
				return nil, in, invalid("file must be .docx")
			}
			if in.Title == "" {
				in.Title = strings.TrimSuffix(filepath.Base(part.FileName()), filepath.Ext(part.FileName()))
			}
			file, err = os.CreateTemp(stateDir, ".docx-*")
			if err != nil {
				part.Close()
				return nil, in, err
			}
			_, err = io.Copy(file, part)
			part.Close()
			if err != nil {
				return nil, in, invalid("invalid or oversized DOCX upload")
			}
		} else {
			raw, err := io.ReadAll(io.LimitReader(part, 16385))
			part.Close()
			if err != nil || len(raw) > 16384 {
				return nil, in, invalid("form field too large")
			}
			text := strings.TrimSpace(string(raw))
			switch name {
			case "title":
				if text != "" {
					in.Title = text
				}
			case "workbook_id":
				if text != "" {
					in.WorkbookID = &text
				}
			case "tags":
				if strings.HasPrefix(text, "[") {
					if json.Unmarshal(raw, &in.Tags) != nil {
						return nil, in, invalid("tags must be a JSON array or comma-separated text")
					}
				} else if text != "" {
					for _, s := range strings.Split(text, ",") {
						if s = strings.TrimSpace(s); s != "" {
							in.Tags = append(in.Tags, s)
						}
					}
				}
			default:
				return nil, in, invalid("unknown form field")
			}
		}
	}
	if file == nil {
		return nil, in, invalid("file is required")
	}
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" || len(in.Title) > 2048 || !utf8.ValidString(in.Title) {
		return nil, in, invalid("title must be valid UTF-8 up to 2048 bytes")
	}
	ok = true
	return file, in, nil
}
