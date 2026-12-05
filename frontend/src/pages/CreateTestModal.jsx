import { useState, useEffect } from "react";
import { X, Plus, Trash2, AlertCircle } from "lucide-react";
import { testApi } from "../api/client";

export const CreateTestModal = ({ onClose, onSuccess }) => {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [duration, setDuration] = useState(30);
  const [maxAttempts, setMaxAttempts] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const [questions, setQuestions] = useState([
    {
      questionText: "",
      options: ["", "", "", ""],
      correctAnswer: 0,
      marks: 1,
    },
  ]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const handleAddQuestion = () => {
    setQuestions([
      ...questions,
      {
        questionText: "",
        options: ["", "", "", ""],
        correctAnswer: 0,
        marks: 1,
      },
    ]);
  };

  const handleRemoveQuestion = (idx) => {
    if (questions.length === 1) return;
    setQuestions(questions.filter((_, i) => i !== idx));
  };

  const handleQuestionTextChange = (idx, text) => {
    const updated = [...questions];
    updated[idx] = { ...updated[idx], questionText: text };
    setQuestions(updated);
  };

  const handleOptionChange = (qIdx, optIdx, text) => {
    const updated = [...questions];
    const nextOptions = [...updated[qIdx].options];
    nextOptions[optIdx] = text;
    updated[qIdx] = { ...updated[qIdx], options: nextOptions };
    setQuestions(updated);
  };

  const handleCorrectAnswerChange = (qIdx, optIdx) => {
    const updated = [...questions];
    updated[qIdx] = { ...updated[qIdx], correctAnswer: optIdx };
    setQuestions(updated);
  };

  const handleMarksChange = (qIdx, marks) => {
    const updated = [...questions];
    updated[qIdx] = { ...updated[qIdx], marks: Math.max(1, Number(marks) || 1) };
    setQuestions(updated);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");

    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      if (!q.questionText.trim()) {
        setError(`Question #${i + 1} is missing question text.`);
        return;
      }
      for (let j = 0; j < q.options.length; j++) {
        if (!q.options[j].trim()) {
          setError(
            `Question #${i + 1}, Option ${String.fromCharCode(65 + j)} cannot be empty.`
          );
          return;
        }
      }
    }

    setLoading(true);
    try {
      const payload = {
        title: title.trim(),
        description: description.trim(),
        duration: Number(duration),
        maxAttempts: Number(maxAttempts),
        questions,
      };

      const res = await testApi.createTest(payload);
      if (res.success) {
        onSuccess(res.data);
        onClose();
      }
    } catch (err) {
      setError(err.message || "Failed to create assessment");
    } finally {
      setLoading(false);
    }
  };

  const totalMarks = questions.reduce((acc, q) => acc + (q.marks || 1), 0);

  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 200 }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-test-title"
    >
      <div
        className="modal-panel"
        style={{
          maxWidth: "820px",
          maxHeight: "90vh",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {/* Pinned Modal Header */}
        <div
          style={{
            padding: "18px 24px",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            background: "#ffffff",
            flexShrink: 0,
          }}
        >
          <div>
            <h2
              id="create-test-title"
              style={{ fontSize: "1.2rem", fontWeight: 700, color: "var(--text-primary)" }}
            >
              Create Proctored MCQ Assessment
            </h2>
            <p style={{ fontSize: "0.84rem", color: "var(--text-secondary)", marginTop: "2px" }}>
              Configure exam metadata, questions, and correct answer keys
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="btn-ghost"
            style={{ padding: "6px", borderRadius: "var(--radius-full)" }}
          >
            <X size={20} />
          </button>
        </div>

        <form
          onSubmit={handleSubmit}
          style={{
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
            flex: 1,
            minHeight: 0,
          }}
        >
          {/* Scrollable Form Body */}
          <div
            style={{
              overflowY: "auto",
              padding: "22px 24px",
              flex: 1,
              background: "var(--bg-primary)",
            }}
          >
            {error && (
              <div role="alert" className="alert alert-danger" style={{ marginBottom: "18px" }}>
                <AlertCircle size={17} style={{ flexShrink: 0, marginTop: "1px" }} />
                <span>{error}</span>
              </div>
            )}

            {/* Test Metadata Card */}
            <div className="surface-card" style={{ padding: "20px", marginBottom: "20px" }}>
              <div className="grid-2">
                <div className="span-2-mobile-reset" style={{ gridColumn: "span 2" }}>
                  <label htmlFor="test-title-input" className="form-label">
                    Assessment Title
                  </label>
                  <input
                    id="test-title-input"
                    type="text"
                    required
                    placeholder="e.g. Distributed Systems & Concurrency Midterm"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="form-input"
                  />
                </div>

                <div className="span-2-mobile-reset" style={{ gridColumn: "span 2" }}>
                  <label htmlFor="test-desc-input" className="form-label">
                    Instructions / Description (Optional)
                  </label>
                  <textarea
                    id="test-desc-input"
                    placeholder="Brief instructions for candidates regarding proctoring rules..."
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    className="form-input"
                    rows={2}
                    style={{ resize: "vertical" }}
                  />
                </div>

                <div>
                  <label htmlFor="test-duration-input" className="form-label">
                    Duration (Minutes)
                  </label>
                  <input
                    id="test-duration-input"
                    type="number"
                    min={1}
                    required
                    value={duration}
                    onChange={(e) => setDuration(e.target.value)}
                    className="form-input"
                  />
                </div>

                <div>
                  <label htmlFor="test-attempts-input" className="form-label">
                    Max Allowed Attempts per Candidate
                  </label>
                  <input
                    id="test-attempts-input"
                    type="number"
                    min={1}
                    max={5}
                    required
                    value={maxAttempts}
                    onChange={(e) => setMaxAttempts(e.target.value)}
                    className="form-input"
                  />
                </div>
              </div>
            </div>

            {/* Questions Section Header */}
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "12px",
                marginBottom: "14px",
              }}
            >
              <h3 style={{ fontSize: "1.05rem", fontWeight: 700, color: "var(--text-primary)" }}>
                Questions ({questions.length}) — Total Marks:{" "}
                <span style={{ color: "var(--brand-primary)" }}>{totalMarks}</span>
              </h3>
              <button
                type="button"
                onClick={handleAddQuestion}
                className="btn-secondary"
                style={{ padding: "7px 14px", fontSize: "0.83rem" }}
              >
                <Plus size={15} />
                Add Question
              </button>
            </div>

            {/* Questions List */}
            <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
              {questions.map((q, qIdx) => (
                <div key={qIdx} className="surface-card" style={{ padding: "18px 20px" }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      marginBottom: "12px",
                    }}
                  >
                    <span style={{ fontWeight: 700, fontSize: "0.92rem", color: "var(--brand-primary)" }}>
                      Question #{qIdx + 1}
                    </span>

                    <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                      <label
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "6px",
                          fontSize: "0.8rem",
                          color: "var(--text-secondary)",
                          fontWeight: 600,
                        }}
                      >
                        <span>Marks:</span>
                        <input
                          type="number"
                          min={1}
                          aria-label={`Marks for Question ${qIdx + 1}`}
                          value={q.marks}
                          onChange={(e) => handleMarksChange(qIdx, e.target.value)}
                          style={{
                            width: "56px",
                            padding: "4px 8px",
                            background: "var(--bg-primary)",
                            border: "1px solid var(--border-strong)",
                            borderRadius: "var(--radius-sm)",
                            color: "var(--text-primary)",
                            textAlign: "center",
                            fontWeight: 600,
                          }}
                        />
                      </label>

                      {questions.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveQuestion(qIdx)}
                          className="btn-ghost"
                          style={{ color: "var(--danger)", padding: "5px" }}
                          title="Delete Question"
                          aria-label={`Delete Question ${qIdx + 1}`}
                        >
                          <Trash2 size={16} />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Question Prompt */}
                  <input
                    type="text"
                    required
                    aria-label={`Question ${qIdx + 1} prompt`}
                    placeholder="Enter multiple-choice question prompt here..."
                    value={q.questionText}
                    onChange={(e) => handleQuestionTextChange(qIdx, e.target.value)}
                    className="form-input"
                    style={{ marginBottom: "14px" }}
                  />

                  {/* Options */}
                  <div className="grid-2" style={{ gap: "10px" }}>
                    {q.options.map((opt, optIdx) => {
                      const isCorrect = q.correctAnswer === optIdx;
                      const letter = String.fromCharCode(65 + optIdx);
                      return (
                        <div
                          key={optIdx}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "8px",
                            background: isCorrect ? "var(--success-bg)" : "var(--bg-primary)",
                            border: `1px solid ${isCorrect ? "var(--success-border)" : "var(--border-strong)"}`,
                            borderRadius: "var(--radius-md)",
                            padding: "8px 12px",
                          }}
                        >
                          <input
                            type="radio"
                            name={`correct_answer_${qIdx}`}
                            aria-label={`Mark Option ${letter} as correct answer for Question ${qIdx + 1}`}
                            checked={isCorrect}
                            onChange={() => handleCorrectAnswerChange(qIdx, optIdx)}
                            title="Mark as correct answer"
                            style={{ accentColor: "var(--success)", cursor: "pointer" }}
                          />
                          <span
                            style={{
                              fontSize: "0.8rem",
                              fontWeight: 700,
                              color: isCorrect ? "var(--success-text)" : "var(--text-muted)",
                            }}
                          >
                            {letter}.
                          </span>
                          <input
                            type="text"
                            required
                            aria-label={`Question ${qIdx + 1} Option ${letter}`}
                            placeholder={`Option ${letter}`}
                            value={opt}
                            onChange={(e) => handleOptionChange(qIdx, optIdx, e.target.value)}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              background: "transparent",
                              border: "none",
                              color: "var(--text-primary)",
                              fontSize: "0.875rem",
                              outline: "none",
                            }}
                          />
                        </div>
                      );
                    })}
                  </div>

                  <div style={{ fontSize: "0.76rem", color: "var(--text-muted)", marginTop: "8px" }}>
                    Select the radio button next to an option to mark it as the correct answer.
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Pinned Modal Footer Actions */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: "10px",
              padding: "14px 24px",
              borderTop: "1px solid var(--border-subtle)",
              background: "#ffffff",
              flexShrink: 0,
            }}
          >
            <button type="button" onClick={onClose} className="btn-secondary">
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="btn-primary"
              style={{ minWidth: "160px" }}
            >
              {loading ? "Publishing…" : "Publish Assessment"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
