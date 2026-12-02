package ai

func (r *jobRegistry) hasActiveJobs() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.executing > 0 {
		return true
	}
	for _, job := range r.jobs {
		if job.metadata.Active && job.ctx.Err() == nil {
			return true
		}
	}
	return false
}
