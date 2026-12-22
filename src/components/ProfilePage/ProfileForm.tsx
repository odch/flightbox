import PropTypes from 'prop-types'
import FieldSet from '../wizards/FieldSet'
import { useTranslation } from 'react-i18next';
import {Field, Form, useForm} from 'react-final-form'
import {renderInputField, renderPhoneField} from '../wizards/renderField'
import React, {useEffect, useRef} from 'react'
import Button from '../Button'
import styled from 'styled-components'

const StyledForm = styled.form`
  display: flex;
  flex-direction: column;
  gap: 1em;
`

const StyledSection = styled.div`
  padding: 1em;
  border: 1px solid #ddd;
  background-color: #fefefe;
  box-shadow: 0 -1px 0 rgba(0,0,0,.03), 0 0 2px rgba(0,0,0,.03), 0 2px 4px rgba(0,0,0,.06);

  input[readonly] {
    background-color: #eee;
  }
`

const StyledSectionTitle = styled.h1`
  font-weight: bold;
  font-size: 1.5em;
  margin-bottom: 1em;
`

// The profile is loaded at sign-in and again when the page mounts, and
// each answer is a new object (with a new aircraft list): final-form's
// default comparison (shallow) would re-initialize the form with an equal
// answer and drop what the pilot typed meanwhile. A changed profile (e.g.
// the answer of a save) still re-initializes it. The profile is the API's
// JSON, so its JSON text compares its content.
const sameContent = (a?: object, b?: object) => JSON.stringify(a) === JSON.stringify(b)

// After a successful save (a new savedCount) the form shows the stored
// profile and is pristine again, also when that equals the loaded one: the
// server trims the texts, so 'Hans ' saved over 'Hans' answers the loaded
// profile, which sameContent does not take over. A failed save keeps what
// was typed.
function ReinitializeAfterSave({savedCount, profile}: {savedCount: number; profile?: object}) {
  const form = useForm()
  const shownCount = useRef(savedCount)

  useEffect(() => {
    if (savedCount !== shownCount.current) {
      shownCount.current = savedCount
      form.reset(profile)
    }
  }, [savedCount])

  return null
}

function ProfileForm(props) {
  const { t } = useTranslation();

  const handleSubmit = (values) => {
    props.saveProfile(values)
  }

  return (
    <Form onSubmit={handleSubmit} initialValues={props.profile} initialValuesEqual={sameContent}>
      {({handleSubmit, dirty, form}) => (
        <StyledForm onSubmit={handleSubmit}>
          <ReinitializeAfterSave savedCount={props.savedCount || 0} profile={props.profile}/>
          <StyledSectionTitle>{t('profile.defaultValues')}</StyledSectionTitle>
          <div>{t('profile.defaultValuesDesc')}</div>
          <StyledSection>
            <StyledSectionTitle>{t('profile.pilot')}</StyledSectionTitle>
            <FieldSet gutter={false}>
              {__CONF__.memberManagement === true && (
                <Field
                  name="memberNr"
                  type="text"
                  label={t('profile.memberNr')}
                  component={renderInputField}
                />
              )}
            </FieldSet>
            <FieldSet gutter={false}>
              <Field
                name="lastname"
                type="text"
                label={t('profile.lastname')}
                component={renderInputField}
              />
              <Field
                name="firstname"
                type="text"
                label={t('profile.firstname')}
                component={renderInputField}
              />
            </FieldSet>
            <FieldSet gutter={false}>
              <Field
                name="email"
                type="email"
                label={t('profile.email')}
                component={renderInputField}
                readOnly={props.emailLocked === true}
              />
              <Field
                name="phone"
                label={t('profile.phone')}
                component={renderPhoneField}
              />
            </FieldSet>
            <Button
              type="submit"
              label={t('profile.save')}
              icon="save"
              disabled={!dirty || props.saving}
              loading={props.saving}
              dataCy="profile-save"
              primary/>
          </StyledSection>
        </StyledForm>
      )}
    </Form>
  )
}

ProfileForm.propTypes = {
  profile: PropTypes.object,
  saving: PropTypes.bool,
  savedCount: PropTypes.number,
  // The profile's address is the one of the sign-in: shown only
  emailLocked: PropTypes.bool,
  saveProfile: PropTypes.func.isRequired
}

export default ProfileForm;
