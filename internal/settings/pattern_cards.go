package settings

import (
	"crypto/rand"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"

	sqlite3 "modernc.org/sqlite/lib"
	c "portfolio/internal/contracts"
)

const patternColumns = "id, title, category, summary, book_name, chapter_ref, print_page, pdf_page, is_book_explicit, attachment_id, created_at"

func scanPatternCard(row scanner) (v c.PatternCard, err error) {
	var created string
	err = row.Scan(&v.ID, &v.Title, &v.Category, &v.Summary, &v.BookName, &v.ChapterRef, &v.PrintPage, &v.PDFPage, &v.IsBookExplicit, &v.AttachmentID, &created)
	if err == nil {
		v.CreatedAt, err = time.Parse(time.RFC3339Nano, created)
	}
	return v, err
}

func listPatternCards(w http.ResponseWriter, r *http.Request, database *sql.DB) {
	rows, err := database.QueryContext(r.Context(), "SELECT "+patternColumns+" FROM pattern_cards ORDER BY category, title, id")
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	defer rows.Close()
	var out c.List[c.PatternCard]
	for rows.Next() {
		v, err := scanPatternCard(rows)
		if err != nil {
			c.InternalError(w, r, err)
			return
		}
		out = append(out, v)
	}
	if err := rows.Err(); err != nil {
		c.InternalError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, out)
}

func createPatternCard(w http.ResponseWriter, r *http.Request, database *sql.DB) {
	savePatternCard(w, r, database, false)
}
func updatePatternCard(w http.ResponseWriter, r *http.Request, database *sql.DB) {
	savePatternCard(w, r, database, true)
}

func savePatternCard(w http.ResponseWriter, r *http.Request, database *sql.DB, update bool) {
	var in *c.PatternCardInput
	if err := c.DecodeJSON(w, r, &in, 64<<10); err != nil || in == nil {
		invalid(w, "Expected a JSON pattern card")
		return
	}
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" || len(in.Title) > 512 {
		invalid(w, "Expected a pattern card title of at most 512 bytes")
		return
	}
	if in.AttachmentID != nil && strings.TrimSpace(*in.AttachmentID) == "" {
		invalid(w, "Invalid attachment_id")
		return
	}
	id := "pc_" + rand.Text()
	query := "INSERT INTO pattern_cards (title,category,summary,book_name,chapter_ref,print_page,pdf_page,is_book_explicit,attachment_id,id) VALUES (?,?,?,?,?,?,?,?,?,?)"
	status := http.StatusCreated
	if update {
		id = r.PathValue("id")
		query = "UPDATE pattern_cards SET title=?,category=?,summary=?,book_name=?,chapter_ref=?,print_page=?,pdf_page=?,is_book_explicit=?,attachment_id=? WHERE id=?"
		status = http.StatusOK
	}
	out, err := scanPatternCard(database.QueryRowContext(r.Context(), query+" RETURNING "+patternColumns, in.Title, in.Category, in.Summary, in.BookName, in.ChapterRef, in.PrintPage, in.PDFPage, in.IsBookExplicit, in.AttachmentID, id))
	switch {
	case errors.Is(err, sql.ErrNoRows):
		c.WriteError(w, http.StatusNotFound, c.CodeNotFound, "Pattern card not found")
	case sqliteCode(err, sqlite3.SQLITE_CONSTRAINT_FOREIGNKEY):
		invalid(w, "Attachment does not exist")
	case err != nil:
		c.InternalError(w, r, err)
	default:
		c.WriteJSON(w, status, out)
	}
}

func deletePatternCard(w http.ResponseWriter, r *http.Request, database *sql.DB) {
	deleteRow(w, r, database, "DELETE FROM pattern_cards WHERE id=?", r.PathValue("id"), "Pattern card", "Pattern card is referenced by ledger records")
}
